import { closeSync, readSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { openArtifact } from './api-artifacts.ts';
import type { ExecutionEvent } from './api-contract.ts';
import type { Job } from './queue-contract.ts';
import type { EventFields, ShiftEvent } from './shift-contract.ts';

const blockSize = 256 * 1024;
const encoder = new TextEncoder();

export function readEventPage(path: string, cursor: number) {
  const file = openArtifact(path);
  if (!file) {
    if (cursor !== 0) throw new Error('event_cursor_expired');
    return { cursor, records: [] as { id: number; value: unknown }[] };
  }
  try {
    if (file.size < cursor) throw new Error('event_cursor_expired');
    if (cursor !== 0) {
      const delimiter = Buffer.alloc(1);
      if (readSync(file.fd, delimiter, 0, 1, cursor - 1) !== 1 || delimiter[0] !== 10) throw new Error('invalid_event_cursor');
    }
    const data = Buffer.alloc(Math.min(blockSize, file.size - cursor));
    const size = readSync(file.fd, data, 0, data.length, cursor);
    const records: { id: number; value: unknown }[] = [];
    let start = 0;
    for (let end = data.indexOf(10); end !== -1 && end < size; end = data.indexOf(10, start)) {
      try { records.push({ id: cursor + end + 1, value: JSON.parse(data.toString('utf8', start, end)) }); }
      catch { /* A partial record left by a terminated writer is not evidence. */ }
      start = end + 1;
    }
    if (size === blockSize && start === 0) throw new Error('event_record_too_large');
    return { cursor: cursor + start, records };
  } finally { closeSync(file.fd); }
}

const fields = ['schemaVersion', 'role', 'attempt', 'status', 'artifact', 'workflowRunId', 'nodeId', 'checkpointId', 'phase',
  'outcome', 'reason', 'open', 'error', 'cap', 'steps', 'gate', 'analyzedRevision', 'findingsStatus', 'findingsCount',
  'baseSha', 'headSha', 'headRepositoryId', 'current'] as const;
function eventFields(value: object): EventFields {
  return Object.fromEntries(fields.flatMap((key) => {
    const item = (value as Record<string, unknown>)[key];
    return item === null || typeof item === 'string' || typeof item === 'number' ? [[key, item]] : [];
  }));
}

export function eventView(value: unknown, context: { shiftId?: string; job?: Job }): ExecutionEvent | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<ShiftEvent>;
  if (typeof item.timestamp !== 'string' || typeof item.kind !== 'string') return null;
  const { job, shiftId } = context;
  if (shiftId && item.shiftId !== shiftId) return null;
  if (job && (item.runId !== job.runId || item.jobId !== job.id)) return null;
  return { schemaVersion: 1, timestamp: item.timestamp, kind: item.kind, shiftId: shiftId ?? item.shiftId ?? null,
    repository: job?.repository ?? item.repository ?? null, repositoryId: job?.repositoryId ?? item.repositoryId ?? null,
    jobId: job?.id ?? item.jobId ?? null, prNumber: job?.number ?? item.prNumber ?? null, runId: job?.runId ?? item.runId ?? null,
    data: eventFields(item.data ?? item) };
}

export function recoveryHistory(path: string, context: { shiftId?: string; job?: Job }): ExecutionEvent[] {
  const recovery = new Set(['shift.recovered', 'job.recovered', 'job.interrupted', 'run.resuming']);
  const events: ExecutionEvent[] = [];
  let cursor = 0;
  // Bound the historical scan; SSE can replay longer streams incrementally.
  while (cursor < 16 * 1024 * 1024) {
    const page = readEventPage(path, cursor);
    if (page.cursor === cursor) return events;
    for (const { value } of page.records) {
      const event = eventView(value, context);
      if (event && (recovery.has(event.kind) ||
        (event.kind === 'job.settled' && typeof event.data.outcome === 'string' && event.data.outcome.endsWith('_indeterminate')))) events.push(event);
    }
    cursor = page.cursor;
  }
  throw new Error('artifact_too_large');
}

export function eventStream(path: string, cursor: number, request: AbortSignal, project: (value: unknown) => ExecutionEvent | null, onClose: () => void, pollMs = 250) {
  let page = readEventPage(path, cursor); // Validate before sending HTTP headers.
  const abort = new AbortController();
  let ended = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const disconnected = () => {
    finish();
    streamController?.close();
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    request.removeEventListener('abort', disconnected);
    abort.abort();
    onClose();
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      request.addEventListener('abort', disconnected, { once: true });
      if (request.aborted) disconnected();
      else controller.enqueue(encoder.encode(': connected\n\n'));
    },
    async pull(controller) {
      try {
        const heartbeat = Date.now() + 15_000;
        while (!ended) {
          cursor = page.cursor;
          const frames = page.records.flatMap(({ id, value }) => {
            const event = project(value);
            return event ? [`id: ${id}\nevent: execution\ndata: ${JSON.stringify(event)}\n\n`] : [];
          }).join('');
          page = { cursor, records: [] };
          if (frames) { controller.enqueue(encoder.encode(frames)); return; }
          if (Date.now() >= heartbeat) { controller.enqueue(encoder.encode(': heartbeat\n\n')); return; }
          await delay(pollMs, undefined, { signal: abort.signal });
          page = readEventPage(path, cursor);
        }
      } catch (error) {
        if (ended) return;
        finish();
        controller.error(error);
      }
    },
    cancel: finish,
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}
