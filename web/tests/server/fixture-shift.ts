import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeBrief } from '../../../src/shift-brief.ts';
import type { ShiftState } from '../../../src/shift-contract.ts';
import { shiftStorage } from '../../../src/shift-state.ts';
import { job, repository, shiftEvent, shiftId } from './fixture.ts';

/** An unfinished shift (no endedAt) with a recorded interruption, and a brief written by the real writer. */
export function writeShift(root: string) {
  const storage = shiftStorage(root);
  const state: ShiftState = {
    id: shiftId, config: { repositories: [repository.name], durationSeconds: 3600, discoverySeconds: 60, jobTimeoutSeconds: 600, maxJobs: 2, maxRetries: 1, maxModelRequests: 10 },
    startedAt: Date.parse('2026-12-20T08:00:00.000Z'), deadline: Date.parse('2026-12-20T09:00:00.000Z'), nextDiscovery: 0, lastSeen: 0,
    phase: 'executing', executionMs: 120_000, idleMs: 30_000, downtimeMs: 5_000, reservedRequests: 4, observedRequests: 3, unobservedAttempts: 0,
    jobs: [{ job, attempts: 2, outcome: 'repair_validated', settled: true }], discovered: [job],
  };
  const directory = join(root, '.tywin', 'shifts', shiftId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  storage.save(state);
  appendFileSync(join(directory, 'events.jsonl'), shiftEvent('shift.started'));
  appendFileSync(join(directory, 'events.jsonl'), shiftEvent('job.interrupted', { outcome: 'worker_interrupted' }, true));
  appendFileSync(join(directory, 'events.jsonl'), shiftEvent('job.recovered', { attempt: 2 }, true));
  writeBrief(root, storage, state);
  return { storage, state, directory };
}
