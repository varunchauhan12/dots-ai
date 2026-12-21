import { describe, expect, it } from 'vitest';
import { EventStream, SseParser } from '../../src/api/sse.ts';
import type { ExecutionEvent } from '../../src/api/types.ts';

const event = (kind: string, extra: Partial<ExecutionEvent> = {}): ExecutionEvent => ({
  schemaVersion: 1, timestamp: '2026-12-20T10:00:00.000Z', kind, shiftId: 'shift-x', repository: null, repositoryId: null,
  jobId: null, prNumber: null, runId: null, data: {}, ...extra,
});
const frame = (id: number, value: ExecutionEvent) => `id: ${id}\nevent: execution\ndata: ${JSON.stringify(value)}\n\n`;

function body(chunks: string[], keepOpen = false) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!keepOpen) controller.close();
    },
  });
}

type Call = { url: string; headers: Record<string, string> };
function fakeFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
    const next = responses.shift();
    if (!next) return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return next();
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
};

describe('SseParser', () => {
  it('assembles frames across arbitrary chunk boundaries and line endings', () => {
    const parser = new SseParser();
    const text = ': connected\r\n\r\nid: 42\r\nevent: execution\r\ndata: {"a":1}\r\n\r\n: heartbeat\n\nid: 77\nevent: execution\ndata: line1\ndata: line2\n\n';
    const frames = [...text].flatMap((char) => parser.feed(char));
    expect(frames).toEqual([
      { id: '42', event: 'execution', data: '{"a":1}' },
      { id: '77', event: 'execution', data: 'line1\nline2' },
    ]);
  });

  it('ignores comment-only heartbeats', () => {
    expect(new SseParser().feed(': heartbeat\n\n: heartbeat\n\n')).toEqual([]);
  });
});

describe('EventStream', () => {
  const fast = { backoff: () => 0, sleep: async () => {}, idleCloseMs: 0 };

  it('replays from the start, then reconnects with Last-Event-ID and never duplicates events', async () => {
    const { fetch, calls } = fakeFetch([
      () => new Response(body([': connected\n\n', frame(100, event('shift.started')), frame(200, event('job.started'))])),
      // The server must resume after 200; an overlapping frame must still not be shown twice.
      () => new Response(body([frame(200, event('job.started')), frame(300, event('job.settled'))], true)),
    ]);
    const stream = new EventStream('/api/shifts/s/events', { ...fast, fetch });
    const unsubscribe = stream.subscribe(() => {});
    await until(() => stream.getSnapshot().events.length === 3);
    expect(calls[0]!.headers['Last-Event-ID']).toBeUndefined();
    expect(calls[1]!.headers['Last-Event-ID']).toBe('200');
    expect(stream.getSnapshot().events.map((item) => item.kind)).toEqual(['shift.started', 'job.started', 'job.settled']);
    expect(stream.getSnapshot().cursor).toBe('300');
    expect(stream.getSnapshot().state).toBe('live');
    unsubscribe();
    stream.stop();
  });

  it('clears the cursor and replays when the server reports an expired cursor (409)', async () => {
    const { fetch, calls } = fakeFetch([
      () => new Response(body([frame(500, event('shift.started'))])),
      () => Response.json({ error: 'event_cursor_expired' }, { status: 409 }),
      () => new Response(body([frame(80, event('shift.started'))], true)),
    ]);
    const stream = new EventStream('/api/shifts/s/events', { ...fast, fetch });
    stream.subscribe(() => {});
    await until(() => calls.length === 3 && stream.getSnapshot().cursor === '80');
    expect(calls[1]!.headers['Last-Event-ID']).toBe('500');
    expect(calls[2]!.headers['Last-Event-ID']).toBeUndefined();
    expect(stream.getSnapshot().events).toHaveLength(1);
    expect(stream.getSnapshot().replays).toBe(1);
    stream.stop();
  });

  it('reports a missing log (404) as unavailable and an auth failure as unauthorized', async () => {
    const missing = new EventStream('/api/jobs/1/events', { ...fast, fetch: fakeFetch([() => Response.json({ error: 'artifact_not_found' }, { status: 404 })]).fetch });
    missing.subscribe(() => {});
    await until(() => missing.getSnapshot().state === 'unavailable');
    missing.stop();

    const denied = new EventStream('/api/jobs/1/events', { ...fast, fetch: fakeFetch([() => Response.json({ error: 'unauthorized' }, { status: 401 })]).fetch });
    denied.subscribe(() => {});
    await until(() => denied.getSnapshot().state === 'unauthorized');
    denied.stop();
  });

  it('ignores non-execution frames and malformed data', async () => {
    const { fetch } = fakeFetch([() => new Response(body(['event: other\ndata: {}\n\n', 'id: 5\nevent: execution\ndata: {not json\n\n', frame(9, event('shift.started'))], true))]);
    const stream = new EventStream('/x', { ...fast, fetch });
    stream.subscribe(() => {});
    await until(() => stream.getSnapshot().events.length === 1);
    expect(stream.getSnapshot().cursor).toBe('9');
    stream.stop();
  });

  it('sends the console CSRF header and asks for an event stream', async () => {
    const { fetch, calls } = fakeFetch([() => new Response(body([], true))]);
    const stream = new EventStream('/x', { ...fast, fetch });
    stream.subscribe(() => {});
    await until(() => calls.length === 1);
    expect(calls[0]!.headers).toMatchObject({ Accept: 'text/event-stream', 'X-Tywin-Console': '1' });
    stream.stop();
  });

  it('closes the connection after the last subscriber leaves', async () => {
    let aborted = false;
    const fetch = (async (_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => { aborted = true; });
      return new Response(body([], true));
    }) as typeof globalThis.fetch;
    const stream = new EventStream('/x', { ...fast, fetch });
    const unsubscribe = stream.subscribe(() => {});
    await until(() => stream.getSnapshot().state === 'live');
    unsubscribe();
    await until(() => aborted && stream.getSnapshot().state === 'idle');
  });
});
