/**
 * Streaming-fetch SSE client for the Tywin `execution` event contract (docs/local-api.md):
 *
 * - Reads frames named `execution`; comments (`: heartbeat`) only count as transport activity.
 * - Tracks the last fully handled `id` per stream URL and reconnects with `Last-Event-ID`.
 * - IDs are byte offsets in one append-only log, so they are never reused across URLs.
 * - A 409 (cursor past a truncated file) clears the cursor and replays from the start.
 * - Streams are shared per URL and closed shortly after the last subscriber leaves, because the
 *   server allows only 16 concurrent streams and never closes a stream on its own.
 */
import { CONSOLE_HEADER } from './client.ts';
import type { ExecutionEvent } from './types.ts';

export interface SseFrame {
  id: string | null;
  event: string;
  data: string;
}

/** Incremental SSE parser (WHATWG event-stream format). Feed decoded text, get complete frames. */
export class SseParser {
  private buffer = '';
  private data: string[] = [];
  private event = '';
  private id: string | null = null;

  feed(text: string): SseFrame[] {
    this.buffer += text;
    const frames: SseFrame[] = [];
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.buffer);
      if (!match) break;
      // A lone trailing \r may be the first half of \r\n; wait for more input.
      if (match[0] === '\r' && match.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      if (line === '') {
        if (this.data.length > 0) frames.push({ id: this.id, event: this.event || 'message', data: this.data.join('\n') });
        this.data = [];
        this.event = '';
        this.id = null;
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') this.data.push(value);
      else if (field === 'event') this.event = value;
      else if (field === 'id' && !value.includes('\0')) this.id = value;
    }
    return frames;
  }
}

export type StreamState =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'unavailable' // 404: no run (or shift) log yet.
  | 'unauthorized'
  | 'failed';

export interface StreamSnapshot {
  url: string;
  state: StreamState;
  events: readonly ExecutionEvent[];
  /** Last fully handled event id for this URL, or null to replay from the start. */
  cursor: string | null;
  error: string | null;
  reconnects: number;
  /** Times the stream replayed from the start after the server rejected the cursor. */
  replays: number;
  lastActivityAt: number | null;
}

export interface StreamOptions {
  fetch?: typeof fetch;
  maxEvents?: number;
  /** Close the connection this long after the last subscriber leaves. */
  idleCloseMs?: number;
  /** Reconnect if no bytes (events or heartbeats) arrive for this long. Server heartbeats every 15 s. */
  stallMs?: number;
  backoff?: (attempt: number) => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const defaultBackoff = (attempt: number) => Math.min(15_000, 1_000 * 2 ** Math.min(attempt, 4)) * (0.8 + Math.random() * 0.4);
const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

function isExecutionEvent(value: unknown): value is ExecutionEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<ExecutionEvent>;
  return event.schemaVersion === 1 && typeof event.timestamp === 'string' && typeof event.kind === 'string' &&
    !!event.data && typeof event.data === 'object';
}

export class EventStream {
  readonly url: string;
  private readonly options: Required<StreamOptions>;
  private snapshot: StreamSnapshot;
  private readonly listeners = new Set<() => void>();
  private running: AbortController | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(url: string, options: StreamOptions = {}) {
    this.url = url;
    this.options = {
      fetch: options.fetch ?? ((...args) => globalThis.fetch(...args)),
      maxEvents: options.maxEvents ?? 5_000,
      idleCloseMs: options.idleCloseMs ?? 5_000,
      stallMs: options.stallMs ?? 45_000,
      backoff: options.backoff ?? defaultBackoff,
      sleep: options.sleep ?? defaultSleep,
    };
    this.snapshot = { url, state: 'idle', events: [], cursor: null, error: null, reconnects: 0, replays: 0, lastActivityAt: null };
  }

  getSnapshot = (): StreamSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (!this.running) this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && !this.idleTimer) {
        this.idleTimer = setTimeout(() => { this.idleTimer = null; if (this.listeners.size === 0) this.stop(); }, this.options.idleCloseMs);
      }
    };
  };

  /** Discards the local buffer and cursor, then replays the stream from its first record. */
  replay(): void {
    this.stop();
    this.update({ events: [], cursor: null, error: null });
    if (this.listeners.size > 0) this.start();
  }

  stop(): void {
    this.running?.abort();
    this.running = null;
    if (this.snapshot.state !== 'idle') this.update({ state: 'idle' });
  }

  private update(patch: Partial<StreamSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private start() {
    const controller = new AbortController();
    this.running = controller;
    void this.loop(controller.signal);
  }

  private async loop(signal: AbortSignal) {
    let attempt = 0;
    while (!signal.aborted) {
      const outcome = await this.connect(signal, attempt > 0);
      if (signal.aborted) return;
      if (outcome === 'replay') { attempt = 0; continue; }
      if (outcome === 'progress') attempt = 0;
      this.update({ reconnects: this.snapshot.reconnects + 1 });
      const slow = this.snapshot.state === 'unavailable' || this.snapshot.state === 'unauthorized';
      await this.options.sleep(slow ? Math.max(5_000, this.options.backoff(attempt)) : this.options.backoff(attempt), signal);
      attempt++;
    }
  }

  /** One connection. Resolves when it ends; never throws. */
  private async connect(signal: AbortSignal, retry: boolean): Promise<'progress' | 'error' | 'replay'> {
    // While waiting for a log to appear (404) or for credentials (401), keep that state visible
    // during retries instead of flickering to "reconnecting".
    const waiting = this.snapshot.state === 'unavailable' || this.snapshot.state === 'unauthorized';
    if (!waiting) this.update({ state: retry ? 'reconnecting' : 'connecting' });
    const connection = new AbortController();
    const abort = () => connection.abort();
    signal.addEventListener('abort', abort, { once: true });
    let stall: ReturnType<typeof setTimeout> | undefined;
    const armStall = () => {
      clearTimeout(stall);
      stall = setTimeout(() => connection.abort(), this.options.stallMs);
    };
    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream', [CONSOLE_HEADER]: '1' };
      if (this.snapshot.cursor) headers['Last-Event-ID'] = this.snapshot.cursor;
      armStall();
      const response = await this.options.fetch(this.url, { headers, signal: connection.signal, cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
        const code = typeof body?.error === 'string' ? body.error : `http_${response.status}`;
        if (response.status === 409 || code === 'invalid_event_cursor') {
          // The log was truncated or replaced; this cursor can never be valid again.
          this.update({ events: [], cursor: null, replays: this.snapshot.replays + 1, error: code });
          return 'replay';
        }
        const state: StreamState = response.status === 404 ? 'unavailable' : response.status === 401 ? 'unauthorized' : 'reconnecting';
        this.update({ state, error: code });
        return 'error';
      }
      if (!response.body) { this.update({ state: 'reconnecting', error: 'empty_stream' }); return 'error'; }

      this.update({ state: 'live', error: null, lastActivityAt: Date.now() });
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const parser = new SseParser();
      let progressed = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        armStall();
        const fresh: ExecutionEvent[] = [];
        let cursor = this.snapshot.cursor;
        for (const frame of parser.feed(value)) {
          if (frame.event !== 'execution') continue;
          if (frame.id !== null && cursor !== null && Number(frame.id) <= Number(cursor)) continue;
          let parsed: unknown;
          try { parsed = JSON.parse(frame.data); } catch { continue; }
          if (isExecutionEvent(parsed)) fresh.push(parsed);
          // The cursor advances only after the frame has been fully handled.
          if (frame.id !== null) cursor = frame.id;
        }
        if (fresh.length > 0 || cursor !== this.snapshot.cursor) {
          progressed = true;
          const events = fresh.length ? [...this.snapshot.events, ...fresh].slice(-this.options.maxEvents) : this.snapshot.events;
          this.update({ events, cursor, lastActivityAt: Date.now() });
        } else {
          this.update({ lastActivityAt: Date.now() });
        }
      }
      // The server never ends a healthy stream; treat a close as a transport drop and reconnect.
      this.update({ state: 'reconnecting', error: 'stream_closed' });
      return progressed ? 'progress' : 'error';
    } catch {
      if (!signal.aborted) this.update({ state: 'reconnecting', error: connection.signal.aborted ? 'stream_stalled' : 'network_error' });
      return 'error';
    } finally {
      clearTimeout(stall);
      signal.removeEventListener('abort', abort);
      connection.abort();
    }
  }
}

const registry = new Map<string, EventStream>();

/** Returns the shared stream for a URL, so every view of one log shares one connection and cursor. */
export function eventStream(url: string): EventStream {
  let stream = registry.get(url);
  if (!stream) {
    stream = new EventStream(url);
    registry.set(url, stream);
  }
  return stream;
}

/** Stops and forgets every shared stream (used by tests). */
export function resetEventStreams(): void {
  for (const stream of registry.values()) stream.stop();
  registry.clear();
}
