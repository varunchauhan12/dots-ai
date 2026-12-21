import { describe, expect, it } from 'vitest';
import type { ExecutionEvent, ShiftView } from '../../src/api/types.ts';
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
