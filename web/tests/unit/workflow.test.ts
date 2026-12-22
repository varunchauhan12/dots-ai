import { describe, expect, it } from 'vitest';
import type { Job, ShiftView } from '../../src/api/types.ts';
import { revisionState, scopeNote } from '../../src/lib/workflow.ts';

const job = (overrides: Partial<Job> = {}): Job => ({ id: 1, repositoryId: 7, repository: 'acme/a', number: 3, title: 't', baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40), headRepositoryId: 7, status: 'queued', current: true, runId: null, outcome: null, updatedAt: '2026-12-21T00:00:00.000Z', ...overrides });

const shift = (authorized: Job[] | undefined, ended = true, startedAt = 1): ShiftView => ({
  process: 'not_observed_here', stopRequested: false,
  budget: { modelRequestLimit: 1, charged: 0, observed: 0, remaining: 1, jobLimit: 1, selected: 0 },
  persisted: { id: 'shift-1234567890', startedAt, deadline: 2, nextDiscovery: 2, lastSeen: 2, phase: 'idle', executionMs: 0, idleMs: 0, downtimeMs: 0,
    reservedRequests: 0, observedRequests: 0, unobservedAttempts: 0, jobs: [], discovered: [], ...(ended ? { endedAt: 3 } : {}),
    config: { repositories: ['acme/a'], durationSeconds: 60, discoverySeconds: 60, jobTimeoutSeconds: 60, maxJobs: 1, maxRetries: 0, maxModelRequests: 1,
      ...(authorized ? { authorizedPullRequests: authorized.map(({ repository, number, baseSha, headSha }) => ({ repository, number, baseSha, headSha })) } : {}) } },
} as ShiftView);

describe('scopeNote', () => {
  it('explains queued revisions from the latest shift covering the repository', () => {
    expect(scopeNote(job(), [shift([job()])])?.label).toBe('Not reached');
    expect(scopeNote(job(), [shift([job({ number: 9 })])])?.label).toBe('Skipped');
    expect(scopeNote(job(), [shift([job({ headSha: 'c'.repeat(40) })])])?.label).toBe('Skipped');
    expect(scopeNote(job(), [shift([job()], false)])?.label).toBe('In scope');
    expect(scopeNote(job(), [shift([job({ number: 9 })], true, 1), shift([job()], true, 5)])?.label).toBe('Not reached');
  });

  it('says nothing for settled, historical or uncovered revisions', () => {
    expect(scopeNote(job({ status: 'repaired' }), [shift([])])).toBeNull();
    expect(scopeNote(job({ current: false }), [shift([])])).toBeNull();
    expect(scopeNote(job({ repository: 'acme/b' }), [shift([])])).toBeNull();
    expect(scopeNote(job(), undefined)).toBeNull();
  });
});

describe('revisionState', () => {
  it('uses the redesigned labels', () => {
    expect(revisionState(job({ status: 'running' })).label).toBe('Executing');
    expect(revisionState(job({ status: 'repaired' })).label).toBe('Validated');
  });
});
