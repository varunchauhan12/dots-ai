/**
 * Turns structured ExecutionEvents into readable log lines. These are persisted workflow,
 * scheduler and specialist events, not shell output; the terminal says so in its header.
 */
import type { ExecutionEvent } from '../api/types.ts';
import { REJECTION_LABELS } from './authorization.ts';

export type EventCategory = 'scheduler' | 'specialist' | 'workflow' | 'checkpoint' | 'model' | 'recovery' | 'result' | 'other';
export type Tone = 'neutral' | 'muted' | 'accent' | 'success' | 'danger' | 'info';

export const CATEGORY_LABELS: Record<EventCategory, string> = {
  scheduler: 'Scheduler',
  specialist: 'Specialist',
  workflow: 'Workflow',
  checkpoint: 'Checkpoint',
  model: 'Model',
  recovery: 'Recovery',
  result: 'Result',
  other: 'Other',
};

export const ROLE_LABELS: Record<string, string> = {
  investigator: 'Investigator',
  repair_engineer: 'Repair engineer',
  reviewer: 'Reviewer',
};

export const RECOVERY_KINDS = new Set(['shift.recovered', 'job.recovered', 'job.interrupted', 'run.resuming']);

export function isIndeterminate(event: ExecutionEvent): boolean {
  return event.kind === 'job.settled' && typeof event.data.outcome === 'string' && event.data.outcome.endsWith('_indeterminate');
}

export function categorize(event: ExecutionEvent): EventCategory {
  const { kind } = event;
  if (RECOVERY_KINDS.has(kind) || isIndeterminate(event)) return 'recovery';
  if (kind === 'workflow.checkpointed') return 'checkpoint';
  if (kind.startsWith('workflow.')) return 'workflow';
  if (kind.startsWith('agent.') || kind.includes('tirion')) return 'specialist';
  if (kind.startsWith('model.')) return 'model';
  if (kind.startsWith('shift.') || kind.startsWith('discovery.') || kind.startsWith('job.') || kind.startsWith('pr.') || kind.endsWith('.discovered')) return 'scheduler';
  if (kind.endsWith('.result') || kind.startsWith('contract.') || kind.startsWith('promotion.') || kind.startsWith('sonar.')) return 'result';
  return 'other';
}

/**
 * Event payloads are untrusted repository-derived content. Strip C0/C1 control characters
 * (which include terminal escape sequences) and cap the length before display.
 */
export function clean(value: unknown, max = 240): string {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const short = (value: unknown) => {
  const text = clean(value, 80);
  // Walk the trailing hex/dash suffix once and find its first run of at least eight hex digits.
  const hex = /^[0-9a-f]$/i;
  let run = 0;
  let start = -1;
  for (let index = text.length - 1; index >= 0; index--) {
    const char = text.charAt(index);
    if (hex.test(char)) {
      if (++run >= 8) start = index;
    } else if (char === '-') run = 0;
    else break;
  }
  return start < 0 ? text : text.slice(start, start + 8);
};

/** ` · base 1234abcd → head 5678ef90` when the event carries revision SHAs. */
function revision(get: (key: string) => string | number | null): string {
  const base = get('baseSha');
  const head = get('headSha');
  if (base == null && head == null) return '';
  return ` · base ${clean(base, 40).slice(0, 8) || '?'} → head ${clean(head, 40).slice(0, 8) || '?'}`;
}

function field(event: ExecutionEvent, key: string): string | number | null {
  const value = event.data[key];
  return value === undefined ? null : value;
}

export function describe(event: ExecutionEvent): { text: string; tone: Tone } {
  const get = (key: string) => field(event, key);
  const role = ROLE_LABELS[String(get('role'))] ?? clean(get('role'));
  switch (event.kind) {
    case 'shift.started': return { text: 'Shift started', tone: 'accent' };
    case 'shift.recovered': return { text: 'Shift recovered after an interruption', tone: 'accent' };
    case 'shift.finished': return { text: `Shift finished · ${clean(get('reason') ?? 'no reason recorded')}`, tone: 'accent' };
    case 'discovery.deferred': return { text: `Discovery deferred · ${clean(get('outcome'))}`, tone: 'muted' };
    case 'repository.discovered':
      return get('error') != null
        ? { text: `Discovery failed · ${clean(get('error'))}`, tone: 'danger' }
        : { text: `Discovery · ${clean(get('open'))} open pull request(s)`, tone: 'neutral' };
    case 'pr.discovered': return { text: `Pull request revision discovered${revision(get)}`, tone: 'neutral' };
    case 'pr.changed':
      return { text: `Pull request revision changed${revision(get)}${get('current') === 0 ? ' · no longer current' : ''}`, tone: 'neutral' };
    case 'pr.revision_rejected': {
      const outcome = clean(get('outcome'));
      // Outside the shift's authorized list is the expected scope boundary, not an execution error.
      return { text: `Revision not run · ${REJECTION_LABELS[outcome] ?? outcome}${revision(get)}`, tone: outcome === 'pr_not_authorized' ? 'muted' : 'accent' };
    }
    case 'sonar.baseline.recorded': {
      const gate = get('gate') != null ? ` · gate ${clean(get('gate'))}` : '';
      const findings = get('findingsCount') != null ? ` · ${clean(get('findingsCount'))} finding(s)` : '';
      return { text: `SonarQube baseline ${clean(get('status'))}${gate}${findings}`, tone: get('status') === 'current' ? 'neutral' : 'muted' };
    }
    case 'sonar.candidate.not_analyzed': return { text: 'SonarQube did not analyze the repaired candidate · test-verified only', tone: 'muted' };
    case 'job.claimed': return { text: 'Job claimed by the queue worker', tone: 'neutral' };
    case 'job.started': return { text: `Job started · attempt ${clean(get('attempt'))}`, tone: 'neutral' };
    case 'job.recovered': return { text: `Job resumed · attempt ${clean(get('attempt'))}`, tone: 'accent' };
    case 'job.interrupted': return { text: `Job interrupted · ${clean(get('outcome') ?? 'no outcome recorded')}`, tone: 'danger' };
    case 'job.settled': {
      const outcome = clean(get('outcome'));
      const tone: Tone = isIndeterminate(event) ? 'danger' : /validated|healthy|already_passing|repaired/.test(outcome) ? 'success' : 'neutral';
      return { text: `Job settled · ${outcome}`, tone };
    }
    case 'agent.attempt.started': return { text: `${role} · attempt ${clean(get('attempt'))} started`, tone: 'info' };
    case 'agent.attempt.finished': {
      const status = clean(get('status'));
      const artifact = get('artifact') != null ? ` → ${clean(get('artifact'))}` : '';
      return { text: `${role} · attempt ${clean(get('attempt'))} ${status}${artifact}`, tone: status === 'succeeded' ? 'success' : 'danger' };
    }
    case 'model.reserved': return { text: `Model budget reserved · up to ${clean(get('cap'))} request(s)`, tone: 'muted' };
    case 'model.observed': return { text: `Model requests observed · ${clean(get('steps'))}`, tone: 'muted' };
    case 'workflow.started': return { text: `Workflow started · ${short(get('workflowRunId'))}`, tone: 'muted' };
    case 'workflow.superstep.started': return { text: 'Superstep started', tone: 'muted' };
    case 'workflow.step.started': return { text: `Step ${clean(get('nodeId'))} started`, tone: 'muted' };
    case 'workflow.step.finished': return { text: `Step ${clean(get('nodeId'))} finished`, tone: 'neutral' };
    case 'workflow.step.failed': {
      const error = get('error') != null ? ` · ${clean(get('error'), 160)}` : '';
      return { text: `Step ${clean(get('nodeId'))} failed${error}`, tone: 'danger' };
    }
    case 'workflow.checkpointed': {
      const id = get('checkpointId') != null ? ` ${short(get('checkpointId'))}` : '';
      const phase = get('phase') != null ? ` · ${clean(get('phase'))}` : '';
      return { text: `Checkpoint${id}${phase}`, tone: 'neutral' };
    }
    case 'workflow.failed': return { text: 'Workflow failed', tone: 'danger' };
    case 'workflow.finished': return { text: 'Workflow finished', tone: 'success' };
    case 'run.resuming':
      return get('checkpointId') != null
        ? { text: `Resuming from checkpoint ${short(get('checkpointId'))}`, tone: 'accent' }
        : { text: `Resuming workflow run ${short(get('workflowRunId'))}`, tone: 'accent' };
    case 'tirion.started':
    case 'external.tirion.started': return { text: 'Repair proposal requested from Tirion', tone: 'info' };
    case 'tirion.finished': {
      const status = clean(get('status') ?? 'no status recorded');
      return { text: `Tirion finished · ${status}`, tone: status === 'proposed' ? 'success' : 'danger' };
    }
    case 'external.tirion.proposed': return { text: 'Tirion returned a repair proposal', tone: 'success' };
    case 'contract.baseline':
    case 'contract.candidate': {
      const stage = event.kind === 'contract.baseline' ? 'Baseline contract tests' : 'Candidate contract tests';
      const status = get('status') != null ? ` · ${clean(get('status'))}` : '';
      const outcome = get('outcome') != null ? ` · ${clean(get('outcome'))}` : '';
      return { text: `${stage}${status}${outcome}`, tone: 'neutral' };
    }
    case 'promotion.applied': return { text: 'Validated candidate promoted', tone: 'success' };
    case 'promotion.reconciled': return { text: 'Promotion already applied before resume · reconciled', tone: 'accent' };
    case 'external.result':
    case 'run.result': {
      const status = clean(get('status'));
      return { text: `Run result · ${status} · ${clean(get('outcome'))}`, tone: status === 'succeeded' ? 'success' : 'danger' };
    }
    default: {
      const details = Object.entries(event.data)
        .filter(([key, value]) => key !== 'schemaVersion' && value !== null)
        .map(([key, value]) => `${key}=${clean(value, 60)}`)
        .join(' ');
      return { text: `${clean(event.kind, 60)}${details ? ` · ${details}` : ''}`, tone: 'neutral' };
    }
  }
}

export function eventContext(event: ExecutionEvent): string {
  const parts: string[] = [];
  if (event.repository) parts.push(`${clean(event.repository, 80)}${event.prNumber != null ? `#${event.prNumber}` : ''}`);
  if (event.jobId != null) parts.push(`job ${event.jobId}`);
  return parts.join(' · ');
}

export function clockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--:--.---';
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export interface LogLine {
  time: string;
  category: EventCategory;
  tone: Tone;
  text: string;
  context: string;
}

export function toLogLine(event: ExecutionEvent): LogLine {
  const { text, tone } = describe(event);
  return { time: clockTime(event.timestamp), category: categorize(event), tone, text, context: eventContext(event) };
}

/** Plain-text line, used for copying and tests. */
export function plainLine(event: ExecutionEvent): string {
  const line = toLogLine(event);
  return `${line.time}  ${CATEGORY_LABELS[line.category].toUpperCase().padEnd(10)}  ${line.text}${line.context ? `  [${line.context}]` : ''}`;
}

const ANSI: Record<Tone, string> = {
  neutral: '\x1b[38;2;232;233;237m',
  muted: '\x1b[38;2;128;133;145m',
  accent: '\x1b[38;2;214;188;135m',
  success: '\x1b[38;2;134;186;156m',
  danger: '\x1b[38;2;220;134;134m',
  info: '\x1b[38;2;150;175;206m',
};
const DIM = '\x1b[38;2;98;103;114m';
const RESET = '\x1b[0m';

/** ANSI-colored line for xterm.js. All interpolated content has passed through clean(). */
export function terminalLine(event: ExecutionEvent): string {
  const line = toLogLine(event);
  const label = CATEGORY_LABELS[line.category].toUpperCase().padEnd(10);
  const context = line.context ? `  ${DIM}${line.context}${RESET}` : '';
  return `${DIM}${line.time}${RESET}  ${ANSI[line.category === 'recovery' ? 'accent' : 'muted']}${label}${RESET}  ${ANSI[line.tone]}${line.text}${RESET}${context}`;
}

/** Specialist attempts reconstructed from agent.attempt.* events, for the activity timeline. */
export interface SpecialistAttempt {
  role: string;
  attempt: number;
  jobId: number | null;
  startedAt: number;
  finishedAt: number | null;
  status: string | null;
}

export function specialistAttempts(events: readonly ExecutionEvent[]): SpecialistAttempt[] {
  const attempts: SpecialistAttempt[] = [];
  const open = new Map<string, SpecialistAttempt>();
  for (const event of events) {
    if (event.kind !== 'agent.attempt.started' && event.kind !== 'agent.attempt.finished') continue;
    const role = String(event.data.role ?? 'unknown');
    const attempt = Number(event.data.attempt ?? 0);
    const key = `${event.runId}:${role}:${attempt}`;
    const at = Date.parse(event.timestamp);
    if (event.kind === 'agent.attempt.started') {
      const entry: SpecialistAttempt = { role, attempt, jobId: event.jobId, startedAt: at, finishedAt: null, status: null };
      open.set(key, entry);
      attempts.push(entry);
    } else {
      const entry = open.get(key);
      if (entry) {
        entry.finishedAt = at;
        entry.status = typeof event.data.status === 'string' ? event.data.status : null;
        open.delete(key);
      }
    }
  }
  return attempts;
}

/** Counts events per fixed time bucket, oldest first, for the activity histogram. */
export function eventBuckets(events: readonly ExecutionEvent[], bucketMs: number, count: number, now = Date.now()): number[] {
  const buckets = new Array<number>(count).fill(0);
  const start = now - bucketMs * count;
  for (const event of events) {
    const at = Date.parse(event.timestamp);
    if (Number.isNaN(at) || at < start || at > now) continue;
    buckets[Math.min(count - 1, Math.floor((at - start) / bucketMs))]! += 1;
  }
  return buckets;
}
