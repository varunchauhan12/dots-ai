import { describe, expect, it } from 'vitest';
import type { ExecutionEvent, Job, ShiftView } from '../../src/api/types.ts';
import { activeJob, revisionState, scopeNote, specialistRuns, workflowSteps } from '../../src/lib/workflow.ts';
import { categorize, clean, describe as describeEvent, eventBuckets, plainLine, specialistAttempts, terminalLine } from '../../src/lib/events.ts';
import { parseDiff } from '../../src/lib/diff.ts';
import { summarizeShift } from '../../src/lib/shift.ts';
import { validateShiftForm } from '../../src/components/StartShiftDialog.tsx';
import { validateRegistration } from '../../src/pages/Repositories.tsx';

const event = (kind: string, data: ExecutionEvent['data'] = {}, extra: Partial<ExecutionEvent> = {}): ExecutionEvent => ({
  schemaVersion: 1, timestamp: '2026-12-20T10:00:00.000Z', kind, shiftId: 'shift-x', repository: 'acme/stock', repositoryId: 5,
  jobId: 3, prNumber: 12, runId: 'run-1', data, ...extra,
});

function shift(overrides: Partial<ShiftView> = {}, persisted: Partial<ShiftView['persisted']> = {}): ShiftView {
  return {
    process: 'not_observed_here', stopRequested: false,
    budget: { modelRequestLimit: 10, charged: 2, observed: 1, remaining: 8, jobLimit: 3, selected: 1 },
    persisted: {
      id: 'shift-00000000-0000-4000-8000-000000000000', config: { repositories: ['acme/stock'], durationSeconds: 60, discoverySeconds: 10, jobTimeoutSeconds: 30, maxJobs: 3, maxRetries: 1, maxModelRequests: 10 },
      startedAt: 1, deadline: 2, nextDiscovery: 1, lastSeen: 1, phase: 'executing', executionMs: 0, idleMs: 0, downtimeMs: 0,
      reservedRequests: 2, observedRequests: 1, unobservedAttempts: 0, jobs: [], discovered: [], ...persisted,
    },
    ...overrides,
  };
}

describe('persisted workflow evidence', () => {
  it('tracks only the active claim and clears it on interruption or settlement', () => {
    const started = event('job.started', {}, { runId: null });
    const evidence = event('workflow.step.started');
    const unrelated = event('job.settled', {}, { jobId: 7 });
    const interrupted = event('job.interrupted');
    const recovered = event('job.recovered');
    expect(activeJob([event('job.started', {}, { jobId: null })])).toBeNull();
    expect(activeJob([started, unrelated])).toMatchObject({ jobId: 3, runId: null });
    expect(activeJob([started, evidence, unrelated])).toMatchObject({ jobId: 3, runId: 'run-1' });
    expect(activeJob([started, evidence, interrupted])).toBeNull();
    expect(activeJob([started, interrupted, recovered])).toMatchObject({ jobId: 3, runId: 'run-1' });
    expect(activeJob([recovered, event('job.settled')])).toBeNull();
  });

  it('keeps unobserved stages pending and attaches specialist detail to the correct workflow node', () => {
    const steps = workflowSteps([
      event('workflow.step.started', { nodeId: 'detect' }),
      event('workflow.step.finished', { nodeId: 'detect' }),
      event('workflow.step.finished', { nodeId: 'validate' }, { jobId: 7 }),
      event('workflow.step.started', { nodeId: 'investigate' }),
      event('agent.attempt.started', { role: 'investigator', attempt: 1 }),
      event('workflow.step.failed', { nodeId: 'repair', error: 'repair failed' }),
      event('agent.attempt.started', { role: 'unknown' }),
    ], 3);
    expect(steps.map(({ id, status }) => [id, status])).toEqual([
      ['detect', 'done'], ['investigate', 'running'], ['repair', 'error'], ['enforce', 'pending'], ['review', 'pending'], ['validate', 'pending'],
    ]);
    expect(steps.find(({ id }) => id === 'investigate')?.detail?.[0]).toMatch(/Investigator/i);
    expect(steps.find(({ id }) => id === 'repair')?.detail?.[0]).toContain('repair failed');
  });

  it('uses the newest covering shift and matches both SHAs when explaining queued work', () => {
    const job: Job = { id: 3, number: 12, repository: 'acme/stock', repositoryId: 5, headRepositoryId: 5,
      title: 'Fixture', status: 'queued', current: true, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40),
      runId: null, updatedAt: '', outcome: null };
    const older = shift();
    const pin = { repository: job.repository, number: 12, baseSha: job.baseSha, headSha: job.headSha };
    const latest = shift({}, { startedAt: 2, config: { ...older.persisted.config, authorizedPullRequests: [pin] } });
    expect(scopeNote(job, [])).toBeNull();
    expect(scopeNote({ ...job, current: false }, [latest])).toBeNull();
    expect(scopeNote({ ...job, repository: 'acme/other' }, [latest])).toBeNull();
    expect(scopeNote({ ...job, status: 'repaired' }, [latest])).toBeNull();
    expect(scopeNote(job, [older, latest])?.label).toBe('In scope');
    expect(scopeNote({ ...job, baseSha: job.headSha }, [older, latest])?.label).toBe('Skipped');
    const ended = { ...latest, persisted: { ...latest.persisted, endedAt: 3 } };
    expect(scopeNote(job, [ended])?.label).toBe('Not reached');
    expect(scopeNote({ ...job, headSha: job.baseSha }, [ended])?.label).toBe('Skipped');
    expect(revisionState({ ...job, status: 'repaired' }).hint).toContain('not applied');
    expect(revisionState({ ...job, status: 'needs_human_review' }).label).toBe('Needs review');
    expect(revisionState({ ...job, status: 'interrupted' }).label).toBe('Interrupted');
  });

  it('preserves recorded outcomes and marks only the affected unfinished attempts', () => {
    const attempt = { role: 'investigator', attempt: 1 };
    const second = { jobId: 7, runId: 'run-2', timestamp: '2026-12-20T10:01:00.000Z' };
    const events = [event('agent.attempt.started', attempt), event('agent.attempt.started', attempt, second),
      event('agent.attempt.finished', { ...attempt, status: 'succeeded', artifact: 'handoff-investigator.json' }),
      event('agent.attempt.started', { role: 'reviewer', attempt: 1 }), event('job.interrupted'),
      event('agent.attempt.finished', { role: 'repair_engineer', attempt: 1 })];
    const runs = specialistRuns(events);
    expect(runs.map(({ runId }) => runId)).toEqual(['run-2', 'run-1']);
    expect(runs[0]?.attempts[0]).toMatchObject({ status: 'open', finishedAt: null });
    expect(runs[1]?.attempts).toMatchObject([{ status: 'succeeded', artifact: 'handoff-investigator.json' }, { status: 'unfinished', finishedAt: null }]);
    expect(specialistRuns([...events, event('shift.finished')])[0]?.attempts[0]?.status).toBe('unfinished');
  });
});

describe('event formatting', () => {
  it('strips terminal escape sequences and control characters from untrusted values', () => {
    const hostile = event('workflow.step.failed', { nodeId: 'repair', error: '\u001b]0;pwned\u0007\u001b[2Jboom\r\nnext' });
    const line = terminalLine(hostile);
    // Only the formatter's own SGR color sequences may appear.
    expect(line.replace(/\u001b\[[0-9;]*m/g, '')).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(line).toContain('boom');
    expect(clean('a\u0000b\u009bc')).toBe('a b c');
  });

  it('describes scheduler, specialist, checkpoint and recovery events', () => {
    expect(describeEvent(event('agent.attempt.finished', { role: 'investigator', attempt: 1, status: 'succeeded', artifact: 'handoff-investigator.json' })).text)
      .toBe('Investigator · attempt 1 succeeded → handoff-investigator.json');
    expect(describeEvent(event('job.settled', { outcome: 'repair_validated' })).tone).toBe('success');
    expect(categorize(event('job.settled', { outcome: 'review_indeterminate' }))).toBe('recovery');
    expect(categorize(event('workflow.checkpointed'))).toBe('checkpoint');
    expect(categorize(event('model.reserved'))).toBe('model');
    expect(describeEvent(event('mystery.kind', { status: 'x', schemaVersion: 1 })).text).toBe('mystery.kind · status=x');
    expect(describeEvent(event('tirion.finished', { status: 'proposed' }))).toEqual({ text: 'Tirion finished · proposed', tone: 'success' });
    expect(categorize(event('external.tirion.proposed'))).toBe('specialist');
    expect(describeEvent(event('contract.candidate', { status: 'passed' })).text).toBe('Candidate contract tests · passed');
    expect(describeEvent(event('run.resuming', { workflowRunId: 'wf-0123456789abcdef' })).text).toBe('Resuming workflow run 01234567');
    expect(categorize(event('run.resuming'))).toBe('recovery');
    expect(plainLine(event('shift.started'))).toMatch(/^\d\d:\d\d:\d\d\.\d{3}  SCHEDULER\s+Shift started  \[acme\/stock#12 · job 3\]$/);
  });

  it('shortens only a trailing ID with a full hexadecimal segment', () => {
    const checkpoint = (checkpointId: string) => describeEvent(event('workflow.checkpointed', { checkpointId })).text;
    expect(checkpoint('cp-1234-89ABCDEF-1234')).toBe('Checkpoint 89ABCDEF');
    expect(checkpoint('cp-0123456789abcdef-12345678')).toBe('Checkpoint 01234567');
    expect(checkpoint('cp-1234567-1234')).toBe('Checkpoint cp-1234567-1234');
    expect(checkpoint('cp-0123456789-note')).toBe('Checkpoint cp-0123456789-note');
    expect(checkpoint(`${'a'.repeat(10_000)}!`)).toBe(`Checkpoint ${'a'.repeat(79)}…`);
  });

  it('pairs specialist attempt start and finish events', () => {
    const attempts = specialistAttempts([
      event('agent.attempt.started', { role: 'reviewer', attempt: 1 }, { timestamp: '2026-12-20T10:00:00.000Z' }),
      event('agent.attempt.finished', { role: 'reviewer', attempt: 1, status: 'failed' }, { timestamp: '2026-12-20T10:00:05.000Z' }),
      event('agent.attempt.started', { role: 'reviewer', attempt: 2 }, { timestamp: '2026-12-20T10:00:06.000Z' }),
    ]);
    expect(attempts.map((item) => [item.attempt, item.status, item.finishedAt === null])).toEqual([[1, 'failed', false], [2, null, true]]);
  });

  it('buckets events by minute', () => {
    const now = Date.parse('2026-12-20T10:10:00.000Z');
    const buckets = eventBuckets([event('a', {}, { timestamp: '2026-12-20T10:09:30.000Z' }), event('b', {}, { timestamp: '2026-12-20T09:00:00.000Z' })], 60_000, 10, now);
    expect(buckets).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });
});

describe('shift status', () => {
  it('does not call an unobserved shift interrupted without recorded evidence', () => {
    const summary = summarizeShift(shift(), []);
    expect(summary.condition).toBe('unobserved');
    expect(summary.label).toBe('Not running in this server');
    expect(summary.label.toLowerCase()).not.toContain('interrupt');
    expect(summary.detail).toContain('No interruption has been recorded');
    expect(summary).toMatchObject({ canResume: true, interruptions: 0 });
  });

  it('reports recorded interruption evidence separately from process observation', () => {
    const summary = summarizeShift(shift(), [event('job.interrupted', { outcome: 'worker_interrupted' }), event('shift.recovered'), event('job.settled', { outcome: 'repair_indeterminate' })]);
    expect(summary).toMatchObject({ condition: 'unobserved', interruptions: 2, recoveries: 1 });
    expect(summary.detail).toContain('2 interruptions, 1 recovery');
  });

  it('handles running, stopping and ended shifts', () => {
    expect(summarizeShift(shift({ process: 'running_here' }))).toMatchObject({ condition: 'running', canStop: true, canResume: false });
    expect(summarizeShift(shift({ process: 'running_here', stopRequested: true }))).toMatchObject({ condition: 'stopping', canStop: false });
    expect(summarizeShift(shift({}, { endedAt: 5, reason: 'deadline' }))).toMatchObject({ condition: 'ended', canStop: false, canResume: false });
  });
});

describe('diff parser', () => {
  it('tracks line numbers across hunks and counts changes', () => {
    const [file] = parseDiff([
      'diff --git a/backend/src/routes/products.ts b/backend/src/routes/products.ts',
      'index d1262d8..158ddcc 100644',
      '--- a/backend/src/routes/products.ts',
      '+++ b/backend/src/routes/products.ts',
      '@@ -18,3 +18,3 @@ export function productsRouter',
      '   // context',
      "-  router.get('/inventory/products', async (req, res) => {",
      "+  router.get('/products', async (req, res) => {",
      '   const query = 1;',
      '',
    ].join('\n'));
    expect(file).toMatchObject({ newPath: 'backend/src/routes/products.ts', additions: 1, deletions: 1 });
    expect(file!.lines.filter((line) => line.type !== 'meta').map((line) => [line.type, line.oldNumber, line.newNumber])).toEqual([
      ['hunk', null, null], ['context', 18, 18], ['del', 19, null], ['add', null, 19], ['context', 20, 20],
    ]);
  });
});

describe('form validation', () => {
  it('validates repository registration like the API', () => {
    expect(validateRegistration('acme/stockroom', 'stockroom')).toEqual({});
    expect(validateRegistration('acme', 'ok').repository).toBeDefined();
    expect(validateRegistration('acme/stock', '../policy.json').policyId).toMatch(/Paths are not accepted/);
    expect(validateRegistration('', '').repository).toBeDefined();
  });

  it('validates shift limits with the backend ranges', () => {
    const values = { durationSeconds: '3600', discoverySeconds: '300', jobTimeoutSeconds: '900', maxJobs: '3', maxRetries: '1', maxModelRequests: '12' };
    expect(validateShiftForm(values, ['acme/stock'])).toEqual({ ok: true, config: { repositories: ['acme/stock'], durationSeconds: 3600, discoverySeconds: 300, jobTimeoutSeconds: 900, maxJobs: 3, maxRetries: 1, maxModelRequests: 12 } });
    const bad = validateShiftForm({ ...values, maxRetries: '4', durationSeconds: '1.5' }, []);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors).sort()).toEqual(['durationSeconds', 'maxRetries', 'repositories']);
  });
});
