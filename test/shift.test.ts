import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createShift } from '../src/shift.ts';
import type { ShiftQueue } from '../src/shift.ts';
import { shiftStorage } from '../src/shift-state.ts';
import type { Job } from '../src/queue-contract.ts';
import type { ShiftEvent } from '../src/shift-contract.ts';

const roots: string[] = [];
const config = { repositories: ['example/one'], durationSeconds: 4, discoverySeconds: 2, jobTimeoutSeconds: 4,
  maxJobs: 5, maxRetries: 1, maxModelRequests: 3 };
const job: Job = { id: 7, repository: 'example/one', repositoryId: 1, number: 21, title: 'Fixture PR',
  baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), headRepositoryId: 1, status: 'queued', current: true,
  runId: null, outcome: null, updatedAt: new Date(0).toISOString() };
const runId = 'run-11111111-1111-1111-1111-111111111111';

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tywin-shift-'));
  roots.push(root);
  let time = 1000;
  const clock = { now: () => time, sleep: async (ms: number) => { time += ms; } };
  const jobs = [{ ...job }];
  const status: ShiftQueue['status'] = async () => ({ jobs, repositories: [{ id: 1, name: job.repository, enabled: true,
    policy: { repository: '.', editable: ['src/'], tests: ['test'], install: false, loopback: false } }] });
  const discover = vi.fn(async () => [{ repository: job.repository, open: jobs.length }]);
  return { root, clock, jobs, status, discover, storage: shiftStorage(root) };
}

function events(root: string, id: string) {
  return readFileSync(join(shiftStorage(root).path(id), 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as ShiftEvent);
}

test('discovers on cadence, processes a healthy revision only once and reports observed idle time', async () => {
  const { root, clock, jobs, status, discover, storage } = fixture();
  const work = vi.fn<ShiftQueue['work']>(async () => {
    await clock.sleep(250);
    return jobs[0] = { ...job, status: 'healthy', outcome: 'already_passing' };
  });
  const shift = createShift(root, { status, discover, work }, clock);
  const brief = await shift.start(config);
  expect(discover).toHaveBeenCalledTimes(2);
  expect(work).toHaveBeenCalledTimes(1);
  expect(brief.timing).toEqual({ executionMs: 250, idleMs: 3750, downtimeMs: 0 });
  expect(brief.modelRequests).toMatchObject({ observed: 0, budgetCharged: 0 });
  expect(brief.repositories[0].processed[0].job.status).toBe('healthy');
  expect(readFileSync(join(storage.path(brief.shiftId), 'brief.md'), 'utf8')).toContain('already\\_passing');
  expect(events(root, brief.shiftId).filter((event) => event.kind === 'pr.discovered')).toHaveLength(1);
});

test('enforces the model budget, distinguishes unknown counts, and links verified evidence', async () => {
  const { root, clock, jobs, status, discover } = fixture();
  const dir = join(root, '.tywin', runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ diff: 'repair.diff', baseline: [{ script: 'test', total: 2, failed: 1, pending: 0, status: 'failed' }], validation: [{ script: 'test', total: 2, failed: 0, pending: 0, status: 'passed' }] }));
  writeFileSync(join(dir, 'repair.diff'), 'fixture diff');
  writeFileSync(join(dir, 'handoff-reviewer.json'), JSON.stringify({ output: { findings: ['Correct fix'] } }));
  const work = vi.fn<ShiftQueue['work']>(async (_id, _sha, controls) => {
    expect(controls?.maxRetries).toBe(1);
    controls!.event('workflow.checkpointed', { runId, checkpointId: 'cp-1' });
    controls!.reserve(2).observed(1);
    expect(controls!.reserve(5).cap).toBe(2);
    expect(() => controls!.reserve(1)).toThrow('shift_model_budget_exhausted');
    return jobs[0] = { ...job, runId, status: 'repaired', outcome: 'repair_validated' };
  });
  const brief = await createShift(root, { status, discover, work }, clock).start(config);
  expect(brief.reason).toBe('model_budget_exhausted');
  expect(brief.modelRequests).toEqual({ observed: 1, budgetCharged: 3, attemptsWithoutCount: 1, ceiling: 3 });
  expect(brief.repositories[0].processed[0]).toMatchObject({ diff: `../../${runId}/repair.diff`, baseline: [{ failed: 1 }],
    validation: [{ failed: 0 }], findings: [{ output: { findings: ['Correct fix'] } }] });
  expect(events(root, brief.shiftId)).toContainEqual(expect.objectContaining({ kind: 'workflow.checkpointed', jobId: job.id, prNumber: 21, runId }));
});

test('resumes persisted job and budget state, tracks downtime, and enforces recovery retry bounds', async () => {
  const { root, clock, jobs, status, discover, storage } = fixture();
  const state = storage.create(config, clock.now());
  state.reservedRequests = 2;
  state.unobservedAttempts = 1;
  state.jobs = [{ job: { ...job, runId }, attempts: 1, settled: false }];
  storage.save(state);
  jobs[0] = { ...job, runId, status: 'interrupted' };
  await clock.sleep(1500);
  const work = vi.fn<ShiftQueue['work']>(async (id, sha, controls) => {
    expect([id, sha, controls?.shiftId]).toEqual([job.id, job.headSha, state.id]);
    expect(controls!.reserve(4).cap).toBe(1);
    return jobs[0];
  });
  const brief = await createShift(root, { status, discover, work }, clock).resume(state.id);
  expect(work).toHaveBeenCalledTimes(1);
  expect(brief.timing.downtimeMs).toBe(1500);
  expect(brief.modelRequests).toMatchObject({ budgetCharged: 3, attemptsWithoutCount: 2 });
  expect(brief.recovery.map(({ kind }) => kind)).toEqual(['shift.recovered', 'job.recovered', 'job.interrupted']);
});

test('prevents simultaneous shifts and supports a durable stop request', async () => {
  const { root, clock, status, discover } = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const work = vi.fn<ShiftQueue['work']>(async () => ({ ...job, status: 'healthy' }));
  const shift = createShift(root, { status, discover: async () => { await gate; return discover(); }, work }, clock);
  let id!: string;
  const started = shift.start(config, (shiftId) => { id = shiftId; });
  try {
    await expect(shift.start(config)).rejects.toThrow('shift_scheduler_busy');
    expect(shift.inspect(id).endedAt).toBeUndefined();
    shift.stop(id);
  } finally { release(); }
  expect(await started).toMatchObject({ reason: 'stop_requested' });
  expect(work).not.toHaveBeenCalled();
});

test('stops after the configured number of jobs without starting an eligible second revision', async () => {
  const { root, clock, jobs, status, discover } = fixture();
  jobs.push({ ...job, id: 8, number: 22 });
  const work = vi.fn<ShiftQueue['work']>(async () => jobs[0] = { ...job, status: 'healthy' });
  const brief = await createShift(root, { status, discover, work }, clock).start({ ...config, maxJobs: 1 });
  expect(brief.reason).toBe('job_budget_exhausted');
  expect(work).toHaveBeenCalledTimes(1);
});
