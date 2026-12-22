import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createApi } from '../src/api.ts';
import type { ExecutionEvent, ShiftView } from '../src/api-contract.ts';
import type { Job, Repository } from '../src/queue-contract.ts';
import { createShift } from '../src/shift.ts';
import type { ShiftQueue } from '../src/shift.ts';
import { shiftStorage } from '../src/shift-state.ts';
import { writeBrief } from '../src/shift-brief.ts';
import { atomicJson } from '../src/recovery.ts';

const token = 'local-api-test-token-with-over-32-characters';
const roots: string[] = [];
const runId = 'run-11111111-1111-4111-8111-111111111111';
const repository: Repository = { id: 5, name: 'fixture/stock', enabled: true,
  policy: { repository: '/approved/local/checkout', editable: ['src/'], tests: ['test'], install: false, loopback: false } };
const job: Job = { id: 1, repository: repository.name, repositoryId: 5, number: 42, title: 'Fixture', baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40), headRepositoryId: 5, status: 'repaired', current: true, runId, outcome: 'repair_validated', updatedAt: '2026-05-06T01:00:00Z' };
const config = { repositories: [repository.name], durationSeconds: 15, discoverySeconds: 1, jobTimeoutSeconds: 2,
  maxJobs: 2, maxRetries: 0, maxModelRequests: 1 };

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-api-'));
  roots.push(root);
  const jobs = [{ ...job }];
  const register = vi.fn(async () => repository);
  const setEnabled = vi.fn(async (_name, enabled) => ({ ...repository, enabled }));
  const work = vi.fn<ShiftQueue['work']>(async () => { throw new Error('unexpected_test_worker'); });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const queue = { register, setEnabled, work, status: async () => ({ repositories: [repository], jobs }),
    discover: async () => { await gate; return [{ repository: repository.name, open: 1 }]; } };
  const clock = { now: () => 1_800_000_000_000, sleep: async () => {} };
  const shift = createShift(root, queue, clock);
  const storage = shiftStorage(root);
  const app = createApi({ root, token, policies: new Map([['other', '/trusted/operator/policy.json']]), queue, shift, pollMs: 5 });
  function send(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return app.request(path, { ...init, headers });
  }
  const post = (path: string, data?: unknown) => send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  return { root, app, send, post, jobs, register, setEnabled, work, release, storage };
}

function createReport(root: string) {
  const directory = join(root, '.tywin', runId);
  mkdirSync(directory, { recursive: true });
  atomicJson(join(directory, 'report.json'), { repository: repository.policy.repository, commit: job.headSha, runId, job: { jobId: job.id,
    prNumber: job.number, repositoryId: repository.id, headSha: job.headSha, baseSha: job.baseSha }, status: 'succeeded', outcome: 'repair_validated',
    diff: 'repair.diff', baseline: [{ failed: 1 }], validation: [{ failed: 0 }] });
  writeFileSync(join(directory, 'repair.diff'), 'diff --git a/src/value.ts b/src/value.ts\n');
  atomicJson(join(directory, 'handoff-investigator.json'), { role: 'investigator', attempt: 1, runId, output: { rootCause: 'Fixture diagnosis' } });
  return directory;
}

test('requires an API token, rejects cross-origin mutations and refuses payload-supplied policy paths', async () => {
  const { app, post, send, register, setEnabled } = fixture();
  expect((await app.request('/api/jobs')).status).toBe(401);
  expect((await app.request('/api/repositories/5/pause', { method: 'POST', headers: { Authorization: 'Bearer invalid' } })).status).toBe(401);
  expect((await send('/api/repositories/5/pause', { method: 'POST', headers: { Origin: 'https://foreign.invalid' } })).status).toBe(403);
  expect((await post('/api/repositories', { repository: 'fixture/other', policyId: '../../private' })).status).toBe(400);
  expect((await post('/api/repositories', { repository: 'fixture/other', policyId: 'missing' })).status).toBe(404);
  expect((await post('/api/repositories', { repository: 'fixture/other', policyId: 'other', path: '/private' })).status).toBe(400);
  expect((await post('/api/repositories', { repository: 'fixture/other', policyId: 'x'.repeat(40_000) })).status).toBe(413);
  expect(register).not.toHaveBeenCalled();
  expect(setEnabled).not.toHaveBeenCalled();
  expect((await post('/api/repositories', { repository: 'fixture/other', policyId: 'other' })).status).toBe(201);
  expect(register).toHaveBeenCalledWith('fixture/other', '/trusted/operator/policy.json');
});

test('lists repositories and current PRs, delegates pause/enable, and filters jobs', async () => {
  const { send, post, setEnabled, jobs } = fixture();
  jobs.push({ ...job, id: 2, current: false });
  expect(await (await send('/api/repositories')).json()).toEqual([repository]);
  expect(await (await send('/api/repositories/5')).json()).toEqual(repository);
  expect(await (await send('/api/repositories/5/prs')).json()).toEqual([job]);
  expect((await post('/api/repositories/5/pause')).status).toBe(200);
  expect((await post('/api/repositories/5/enable')).status).toBe(200);
  expect(setEnabled.mock.calls).toEqual([[repository.name, false], [repository.name, true]]);
  expect((await send('/api/repositories/999')).status).toBe(404);
  expect(await (await send('/api/jobs?repository=fixture%2Fstock&status=healthy')).json()).toEqual([]);
  expect((await (await send('/api/jobs?repository=fixture%2Fstock&status=repaired')).json()).map(({ id }: Job) => id)).toEqual([1, 2]);
  expect((await send('/api/jobs?status=bogus')).status).toBe(400);
});

test('serves registered run artifacts, withholds stale or symlinked patches, and hides checkpoint state', async () => {
  const { root, send, jobs } = fixture();
  const directory = createReport(root);
  const checkpoint = { ...job, workflowRunId: 'omega-run', checkpoint: { id: 'checkpoint-1', phase: 'finished', state: { arbitrary: 'private' } } };
  writeFileSync(join(directory, 'checkpoints.jsonl'), `${JSON.stringify(checkpoint)}\n{partial`);
  atomicJson(join(directory, 'checkpoint.json'), checkpoint);
  const detail = await (await send('/api/jobs/1')).json();
  expect(detail).toMatchObject({ job, findings: [{ output: { rootCause: 'Fixture diagnosis' } }], baseline: [{ failed: 1 }], validation: [{ failed: 0 }], diffAvailable: true });
  expect(detail.report).not.toHaveProperty('repository');
  expect(await (await send('/api/jobs/1/checkpoints')).json()).toEqual([{ runId, workflowRunId: 'omega-run', checkpoint: { id: 'checkpoint-1', phase: 'finished' } }]);
  expect(await (await send('/api/jobs/1/diff')).text()).toContain('diff --git');
  jobs[0].current = false;
  expect((await send('/api/jobs/1/diff')).status).toBe(404);
  jobs[0].current = true;
  rmSync(join(directory, 'repair.diff'));
  symlinkSync(join(directory, 'report.json'), join(directory, 'repair.diff'));
  expect((await send('/api/jobs/1/diff')).status).toBe(404);
  expect((await send('/api/jobs/1/%2e%2e%2f%2e%2e%2fpackage.json')).status).toBe(404);
});

async function nextEvent(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error('event_stream_closed');
    const message = decoder.decode(value);
    const match = /^id: (\d+)\nevent: execution\ndata: (.+)$/m.exec(message);
    if (match) return { cursor: match[1], data: JSON.parse(match[2]) as ExecutionEvent };
  }
}

test('reconnects with the last complete SSE cursor and streams real subsequent writes without duplicates', async () => {
  const { send, storage } = fixture();
  const state = storage.create(config, 0);
  const base = `/api/shifts/${state.id}`;
  storage.event(state, 1, 'workflow.checkpointed', job, { checkpointId: 'checkpoint-a', outcome: 'résumé' });
  const response = await send(`${base}/events`);
  expect(response.headers.get('Content-Type')).toContain('text/event-stream');
  const reader = response.body!.getReader();
  const first = await nextEvent(reader);
  expect(first.data).toMatchObject({ kind: 'workflow.checkpointed', runId, shiftId: state.id, repositoryId: repository.id,
    repository: repository.name, jobId: job.id, prNumber: job.number, data: { checkpointId: 'checkpoint-a', outcome: 'résumé' } });
  await reader.cancel();

  const log = join(storage.path(state.id), 'events.jsonl');
  appendFileSync(log, '{partial');
  const resumed = await send(`${base}/events?after=0`, { headers: { 'Last-Event-ID': first.cursor } });
  const resumedReader = resumed.body!.getReader();
  try {
    const pending = nextEvent(resumedReader);
    appendFileSync(log, '\n');
    storage.event(state, 2, 'job.recovered', job, { attempt: 2 });
    const replay = await pending;
    expect(replay.data.kind).toBe('job.recovered');
    expect(Number(replay.cursor)).toBeGreaterThan(Number(first.cursor));
    expect(await (await send(`${base}/recovery`)).json()).toEqual([replay.data]);
  } finally { await resumedReader.cancel(); }
  expect((await send(`${base}/events`, { headers: { 'Last-Event-ID': '1' } })).status).toBe(400);
  expect((await send(`${base}/events?after=999999`)).status).toBe(409);
});

test('streams the queued run journal without exposing unrelated or raw diagnostic fields', async () => {
  const { root, send } = fixture();
  const directory = createReport(root);
  const entry = { timestamp: '2026-05-06T01:00:00Z', kind: 'run.resuming', jobId: job.id, runId, checkpointId: 'checkpoint-a', raw: 'private' };
  writeFileSync(join(directory, 'events.jsonl'), `${JSON.stringify({ ...entry, jobId: 100 })}\n${JSON.stringify(entry)}\n`);
  const response = await send('/api/jobs/1/events');
  const reader = response.body!.getReader();
  try {
    const event = await nextEvent(reader);
    expect(event.data).toMatchObject({ kind: 'run.resuming', repository: repository.name, jobId: job.id, data: { checkpointId: 'checkpoint-a' } });
    expect(event.data.data).not.toHaveProperty('raw');
    expect(await (await send('/api/jobs/1/recovery')).json()).toEqual([event.data]);
  } finally { await reader.cancel(); }
});

async function waitForEnd(send: ReturnType<typeof fixture>['send'], path: string) {
  await vi.waitFor(async () => {
    const state: ShiftView = await (await send(path)).json();
    expect(state.persisted.reason).toBe('stop_requested');
    expect(state.process).toBe('not_observed_here');
  });
}

test('validates shift config and holds the production scheduler lock until cooperative stop', async () => {
  const { post, send, release, work } = fixture();
  expect((await post('/api/shifts', { ...config, maxModelRequests: -1 })).status).toBe(400);
  const invalidAuthorization = await post('/api/shifts', { ...config, authorizedPullRequests: [{ number: 1 }] });
  expect(invalidAuthorization.status).toBe(400);
  expect(await invalidAuthorization.json()).toMatchObject({ error: 'invalid_shift_authorized_pull_requests' });
  expect((await post('/api/shifts', { ...config, secret: 'ignored?' })).status).toBe(400);
  expect((await post('/api/shifts', { ...config, repositories: ['other/repo'] })).status).toBe(422);
  const started = await post('/api/shifts', config);
  expect(started.status).toBe(202);
  const state: ShiftView = await started.json();
  const path = `/api/shifts/${state.persisted.id}`;
  try {
    expect((await post('/api/shifts', config)).status).toBe(409);
    expect(await (await send(path)).json()).toMatchObject({ process: 'running_here', budget: { remaining: 1, charged: 0 } });
    expect(await (await post(`${path}/stop`)).json()).toMatchObject({ stopRequested: true });
  } finally { release(); }
  await waitForEnd(send, path);
  expect((await post(`${path}/resume`)).status).toBe(409);
  expect(work).not.toHaveBeenCalled();
});

test('resumes persisted state under the original id and serves completed JSON and scoped Markdown briefs', async () => {
  const { root, post, send, storage, release } = fixture();
  const state = storage.create(config, 1_799_999_999_850);
  const path = `/api/shifts/${state.id}`;
  expect(await (await send(path)).json()).toMatchObject({ process: 'not_observed_here' });
  const resumed = await post(`${path}/resume`);
  expect(resumed.status).toBe(202);
  try {
    expect(await resumed.json()).toMatchObject({ persisted: { id: state.id, downtimeMs: 150 }, process: 'running_here' });
    expect((await post(`${path}/stop`)).status).toBe(202);
  } finally { release(); }
  await waitForEnd(send, path);
  const other = storage.create({ ...config, repositories: ['fixture/stock', 'other/repo'] }, 0);
  other.endedAt = 10;
  storage.save(other);
  writeBrief(root, storage, other);
  const full = await send(`/api/shifts/${other.id}/brief?download=1`);
  expect(full.headers.get('Content-Disposition')).toContain('.json');
  expect((await full.json()).repositories).toHaveLength(2);
  const filtered = await send(`/api/shifts/${other.id}/brief?format=md&repository=fixture%2Fstock`);
  expect(filtered.headers.get('Content-Disposition')).toContain('.md');
  expect(await filtered.text()).not.toContain('other/repo');
  expect((await (await send('/api/shifts')).json()).map((item: ShiftView) => item.persisted.id)).toContain(state.id);
  expect(await (await send(`${path}/recovery`)).json()).toMatchObject([{ kind: 'shift.recovered', shiftId: state.id }]);
});

test('discovers one repository on request and maps discovery failures without leaking diagnostics', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-api-discover-'));
  roots.push(root);
  let enabled = true;
  let result: { repository: string; open?: number; error?: string } = { repository: repository.name, open: 1 };
  const discover = vi.fn(async (_name?: string) => [result]);
  const status = async () => ({ repositories: [{ ...repository, enabled }], jobs: [job, { ...job, id: 2, current: false }] });
  const queue = { register: vi.fn(), setEnabled: vi.fn(), status, discover };
  const shift = { start: vi.fn(), resume: vi.fn(), stop: vi.fn() };
  const app = createApi({ root, token, policies: new Map(), queue, shift: shift as never, pollMs: 5 });
  const post = (path: string, headers: Record<string, string> = {}) => app.request(path, { method: 'POST', headers: { Authorization: `Bearer ${token}`, ...headers } });

  const ok = await post('/api/repositories/5/discover');
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ repository: repository.name, open: 1, jobs: [job] });
  expect(discover).toHaveBeenCalledWith(repository.name);

  result = { repository: repository.name, error: 'github_http_403' };
  expect([(await post('/api/repositories/5/discover')).status]).toEqual([502]);
  result = { repository: repository.name, error: 'invalid_github_pull_request' };
  const failed = await post('/api/repositories/5/discover');
  expect([failed.status, await failed.json()]).toEqual([502, { error: 'discovery_failed' }]);
  result = { repository: repository.name, error: 'queue_busy' };
  expect((await post('/api/repositories/5/discover')).status).toBe(409);

  enabled = false;
  const paused = await post('/api/repositories/5/discover');
  expect([paused.status, await paused.json()]).toEqual([409, { error: 'repository_paused' }]);
  expect((await post('/api/repositories/999/discover')).status).toBe(404);
  expect((await post('/api/repositories/5/discover', { Origin: 'https://foreign.invalid' })).status).toBe(403);
  expect((await app.request('/api/repositories/5/discover', { method: 'POST' })).status).toBe(401);
  expect(discover).toHaveBeenCalledTimes(4);

  const readOnly = createApi({ root, token, policies: new Map(), queue: { register: vi.fn(), setEnabled: vi.fn(), status }, shift: shift as never });
  enabled = true;
  expect((await readOnly.request('/api/repositories/5/discover', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).status).toBe(404);
});

test('lists only registry policies with readiness codes and accepts no policy input', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-api-policies-'));
  roots.push(root);
  writeFileSync(join(root, 'bad.policy.json'), JSON.stringify({ repository: '.', revision: 'main', editable: ['src/'], tests: ['rm -rf /'], install: false, loopback: false }));
  writeFileSync(join(root, 'escape.policy.json'), JSON.stringify({ repository: '.', revision: 'main', editable: ['src/'], tests: ['test'], install: false, loopback: false }));
  const status = async () => ({ repositories: [repository], jobs: [] });
  const app = createApi({ root, token, policies: new Map([['missing', join(root, 'none.json')], ['bad', join(root, 'bad.policy.json')], ['escape', join(root, 'escape.policy.json')]]),
    queue: { register: vi.fn(), setEnabled: vi.fn(), status }, shift: { start: vi.fn(), resume: vi.fn(), stop: vi.fn() } as never });
  const get = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  const listed = await (await get('/api/policies')).json() as { policyId: string; ready: boolean; checks: { check: string; code: string | null }[] }[];
  expect(listed.map(({ policyId, ready, checks }) => [policyId, ready, checks.filter((c) => c.code).map((c) => `${c.check}:${c.code}`)])).toEqual([
    ['bad', false, ['policy:invalid_external_policy']],
    // The checkout must sit outside the Tywin state directory and be a Git root; this temp root is neither.
    ['escape', false, [expect.stringMatching(/^checkout:/)]],
    ['missing', false, ['policy:policy_file_missing']]]);
  expect(JSON.stringify(listed)).not.toContain('none.json');
  expect((await get('/api/policies', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })).status).toBe(404);
  expect((await get('/api/policies?path=/etc/passwd')).status).toBe(200);
  expect((await app.request('/api/policies')).status).toBe(401);
});
