import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { streamPaths } from '../../src/api/client.ts';
import { EventStream } from '../../src/api/sse.ts';
import { shiftEvent, shiftId } from './fixture.ts';
import { startBackend } from './fixture-server.ts';
import { close, startProxy } from './helpers.ts';

let backend: Awaited<ReturnType<typeof startBackend>>;
let proxy: Awaited<ReturnType<typeof startProxy>>;

beforeAll(async () => {
  backend = await startBackend();
  proxy = await startProxy(backend.url);
});

afterAll(async () => {
  if (proxy) await close(proxy.server);
  if (backend) await backend.stop();
});

const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};

function stream(path: string) {
  const fetch = ((input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Origin', proxy.origin);
    return globalThis.fetch(`${proxy.origin}${input}`, { ...init, headers });
  }) as typeof globalThis.fetch;
  return new EventStream(path, { fetch, backoff: () => 10, idleCloseMs: 0 });
}

it('replays persisted shift events, then delivers new ones live through the proxy', async () => {
  const events = stream(streamPaths.shift(shiftId));
  events.subscribe(() => {});
  await until(() => events.getSnapshot().events.length === 3);
  expect(events.getSnapshot().events.map((event) => event.kind)).toEqual(['shift.started', 'job.interrupted', 'job.recovered']);
  appendFileSync(join(backend.shiftDirectory, 'events.jsonl'), shiftEvent('agent.attempt.started', { role: 'reviewer', attempt: 1 }, true));
  await until(() => events.getSnapshot().events.length === 4);
  expect(events.getSnapshot().events[3]).toMatchObject({ kind: 'agent.attempt.started', jobId: 1, data: { role: 'reviewer', attempt: 1 } });
  expect(events.getSnapshot().state).toBe('live');
  events.stop();
});

it('reconnects with Last-Event-ID without duplicating or losing events', async () => {
  const first = stream(streamPaths.shift(shiftId));
  first.subscribe(() => {});
  await until(() => first.getSnapshot().events.length >= 3);
  const cursor = first.getSnapshot().cursor;
  first.stop();
  appendFileSync(join(backend.shiftDirectory, 'events.jsonl'), shiftEvent('shift.finished', { reason: 'deadline' }));
  // Resume the same stream object: it keeps its cursor and buffer, like a dropped connection.
  first.subscribe(() => {});
  await until(() => first.getSnapshot().events.at(-1)?.kind === 'shift.finished');
  const kinds = first.getSnapshot().events.map((event) => event.kind);
  expect(new Set(kinds).size).toBe(kinds.length);
  expect(Number(first.getSnapshot().cursor)).toBeGreaterThan(Number(cursor));
  first.stop();
});

it('reports a job stream as live for a job with a run', async () => {
  const events = stream(streamPaths.job(1));
  events.subscribe(() => {});
  await until(() => events.getSnapshot().events.length === 3);
  expect(events.getSnapshot().events.map((event) => event.kind)).toEqual(['workflow.started', 'run.resuming', 'agent.attempt.started']);
  events.stop();
});
