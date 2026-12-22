/**
 * Workflow stages reconstructed from persisted events. Everything here is derived from recorded
 * `workflow.step.*`, `agent.attempt.*` and `job.*` events; nothing is inferred from time alone.
 */
import type { ExecutionEvent, Job, ShiftView } from '../api/types.ts';
import type { AgentStep, AgentStepStatus } from '../components/vendor/ai-loading.tsx';
import { clean, describe } from './events.ts';

/** Node order of the Tywin repair workflow (src/external.ts, workflow v2). */
export const STAGES = [
  { node: 'detect', label: 'Baseline tests' },
  { node: 'investigate', label: 'Investigator' },
  { node: 'repair', label: 'Repair engineer' },
  { node: 'enforce', label: 'Policy check' },
  { node: 'review', label: 'Reviewer' },
  { node: 'validate', label: 'Validation' },
] as const;

export const STAGE_LABEL: Record<string, string> = Object.fromEntries([['input', 'Input'], ...STAGES.map((stage) => [stage.node, stage.label])]);

/** The job a shift is currently working on: started or resumed and not yet settled or interrupted. */
export interface ActiveJob { jobId: number; runId: string | null; repository: string | null; prNumber: number | null }

export function activeJob(events: readonly ExecutionEvent[]): ActiveJob | null {
  let active: ActiveJob | null = null as ActiveJob | null;
  for (const event of events) {
    if ((event.kind === 'job.started' || event.kind === 'job.recovered') && event.jobId != null) {
      active = { jobId: event.jobId, runId: event.runId, repository: event.repository, prNumber: event.prNumber };
    } else if (active && event.jobId === active.jobId && (event.kind === 'job.settled' || event.kind === 'job.interrupted')) {
      active = null;
    } else if (active && event.jobId === active.jobId && event.runId) {
      active = { ...active, runId: event.runId };
    }
  }
  return active;
}

/** Steps for AI Loading, from one job's recorded events. Stages with no event yet stay pending. */
export function workflowSteps(events: readonly ExecutionEvent[], jobId: number): AgentStep[] {
  const status = new Map<string, AgentStepStatus>();
  const detail = new Map<string, string[]>();
  const push = (node: string, line: string) => detail.set(node, [...(detail.get(node) ?? []), clean(line, 90)]);
  const roleNode: Record<string, string> = { investigator: 'investigate', repair_engineer: 'repair', reviewer: 'review' };
  for (const event of events) {
    if (event.jobId !== jobId) continue;
    const node = typeof event.data.nodeId === 'string' ? event.data.nodeId : typeof event.data.role === 'string' ? roleNode[event.data.role] : undefined;
    if (!node) continue;
    if (event.kind === 'workflow.step.started') status.set(node, 'running');
    else if (event.kind === 'workflow.step.finished') status.set(node, 'done');
    else if (event.kind === 'workflow.step.failed') { status.set(node, 'error'); push(node, describe(event).text); }
    else if (event.kind.startsWith('agent.attempt.')) push(node, describe(event).text);
  }
  return STAGES.map(({ node, label }) => ({ id: node, label, status: status.get(node) ?? 'pending', detail: detail.get(node) }));
}

/** Concise, distinguishable labels for the Pull Requests table and detail panel. */
export function revisionState(job: Job): { label: string; tone: 'muted' | 'info' | 'ok' | 'gold' | 'bad'; hint: string } {
  switch (job.status) {
    case 'queued': return { label: 'Queued', tone: 'muted', hint: 'Waiting to be authorized in a shift' };
    case 'running': return { label: 'Executing', tone: 'info', hint: 'A shift is running its workflow' };
    case 'healthy': return { label: 'Healthy', tone: 'ok', hint: 'Original tests already pass; no repair needed' };
    case 'repaired': return { label: 'Validated', tone: 'gold', hint: 'A patch passed the original tests; not applied' };
    case 'rejected': return { label: 'Rejected', tone: 'bad', hint: 'The reviewer rejected the proposed patch' };
    case 'needs_human_review': return { label: 'Needs review', tone: 'gold', hint: 'An outcome is indeterminate; a human must decide' };
    case 'interrupted': return { label: 'Interrupted', tone: 'bad', hint: 'The run stopped before finishing; it can resume' };
    case 'failed': return { label: 'Failed', tone: 'bad', hint: 'The run ended without a validated repair' };
  }
}

/**
 * Why a queued revision has not run, from persisted shift configs only. The backend keeps such
 * revisions `queued`; this explains them without inventing a status:
 * - "In scope": a running shift authorized this exact revision.
 * - "Not reached": the latest shift covering the repository authorized it but ended first.
 * - "Skipped": the latest shift covering the repository pinned other revisions; this one was outside its scope.
 */
export function scopeNote(job: Job, shifts: readonly ShiftView[] | undefined): { label: string; hint: string } | null {
  if (job.status !== 'queued' || !job.current || !shifts?.length) return null;
  const covering = shifts.filter((view) => view.persisted.config.repositories.includes(job.repository))
    .sort((a, b) => b.persisted.startedAt - a.persisted.startedAt)[0];
  if (!covering) return null;
  const pinned = covering.persisted.config.authorizedPullRequests;
  const authorized = !pinned || pinned.some((entry) => entry.repository === job.repository && entry.number === job.number
    && entry.headSha === job.headSha && entry.baseSha === job.baseSha);
  const shift = covering.persisted.id.slice(0, 14);
  if (covering.persisted.endedAt === undefined) {
    return authorized ? { label: 'In scope', hint: `Authorized in the running ${shift}; waiting for a job slot` }
      : { label: 'Skipped', hint: `Not in the authorization scope of the running ${shift}` };
  }
  return authorized ? { label: 'Not reached', hint: `Authorized in ${shift}, which ended before this revision ran` }
    : { label: 'Skipped', hint: `Outside the authorization scope of ${shift}. This is expected, not an error.` };
}

/** One specialist attempt, as recorded by agent.attempt.* events. */
export interface RecordedAttempt {
  id: string; role: string; attempt: number; startedAt: number; finishedAt: number | null;
  /** `succeeded`, `invalid_output` or `failed` when finished; `open` while running; `unfinished` when the job settled without a finish record. */
  status: string; artifact: string | null;
}

/** Specialist attempts grouped by workflow run, newest run first. */
export interface RecordedRun { runId: string; jobId: number | null; repository: string | null; prNumber: number | null; attempts: RecordedAttempt[]; lastAt: number }

export function specialistRuns(events: readonly ExecutionEvent[]): RecordedRun[] {
  const runs = new Map<string, RecordedRun>();
  const open = new Map<string, RecordedAttempt>();
  for (const event of events) {
    const at = Date.parse(event.timestamp);
    if ((event.kind === 'job.settled' || event.kind === 'job.interrupted' || event.kind === 'shift.finished')) {
      for (const [key, attempt] of open) {
        const run = runs.get(key.split('|')[0]!);
        if (event.kind === 'shift.finished' || run?.jobId === event.jobId) { attempt.status = 'unfinished'; open.delete(key); }
      }
      continue;
    }
    if (event.kind !== 'agent.attempt.started' && event.kind !== 'agent.attempt.finished') continue;
    const runId = event.runId ?? 'unknown';
    const run = runs.get(runId) ?? { runId, jobId: event.jobId, repository: event.repository, prNumber: event.prNumber, attempts: [], lastAt: at };
    runs.set(runId, run);
    run.lastAt = Math.max(run.lastAt, at);
    const role = String(event.data.role ?? 'unknown');
    const attempt = Number(event.data.attempt ?? 0);
    const key = `${runId}|${role}|${attempt}`;
    if (event.kind === 'agent.attempt.started') {
      const entry: RecordedAttempt = { id: `${key}|${run.attempts.length}`, role, attempt, startedAt: at, finishedAt: null, status: 'open', artifact: null };
      open.set(key, entry);
      run.attempts.push(entry);
    } else {
      const entry = open.get(key);
      if (!entry) continue;
      entry.finishedAt = at;
      entry.status = typeof event.data.status === 'string' ? event.data.status : 'failed';
      entry.artifact = typeof event.data.artifact === 'string' ? event.data.artifact : null;
      open.delete(key);
    }
  }
  return [...runs.values()].sort((a, b) => b.lastAt - a.lastAt);
}
