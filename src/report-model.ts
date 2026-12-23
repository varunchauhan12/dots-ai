/**
 * Report model: everything the Morning Report PDFs show, derived deterministically from a shift's persisted
 * evidence (brief.json, state.json, events.jsonl and each run's artifacts). Read-only: nothing is written,
 * no model is called, and missing optional evidence is reported as missing rather than guessed.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SKIPPED_OUTCOMES } from './notify.ts';
import type { MorningBrief } from './shift-brief.ts';
import type { ShiftState } from './shift-contract.ts';
import { validRunId } from './recovery.ts';

export const REPORT_SCHEMA_VERSION = 1;

type Processed = MorningBrief['repositories'][number]['processed'][number];
type TestRun = { script: string; total: number; failed: number; pending: number; status: string; inventory?: string; failures?: string[]; exitCode?: number | null };
type ShiftEvent = { timestamp: string; kind: string; jobId?: number | null; prNumber?: number | null; repository?: string | null; data?: Record<string, unknown> };

export interface ReportTest { script: string; total: number; failed: number; pending: number; passed: number; status: string; inventory: string | null }
export interface ReportFailure { name: string; error: string | null }
export interface ReportSpecialist { role: string; attempt: number; startedAt: string; finishedAt: string | null; durationMs: number | null; status: string }
export interface ReportPr {
  repository: string; number: number; title: string; url: string; baseSha: string; headSha: string; jobId: number; runId: string | null;
  result: 'repaired' | 'healthy' | 'unresolved'; outcome: string; reason: string; attempts: number; current: boolean;
  startedAt: string | null; settledAt: string | null;
  tests: { before: ReportTest[]; after: ReportTest[]; inventoryUnchanged: boolean | null };
  failingBefore: ReportFailure[]; failingBeforeTotal: number; failingAfter: ReportFailure[]; failingAfterTotal: number; failuresEliminated: number;
  investigator: { rootCause: string; evidence: string[]; guidance: string } | null;
  repairEngineer: { edits: { path: string }[] } | null;
  reviewer: { verdict: string; findings: string[] } | null;
  diff: string | null; diffStats: { files: string[]; additions: number; deletions: number } | null;
  specialists: ReportSpecialist[]; modelRequests: { reserved: number; observed: number };
  checkpoints: { count: number; resumes: number; lastPhase: string | null; lastAt: string | null };
  recovery: { at: string; kind: string }[];
  publication: { state: string; commitSha: string | null; at: string | null } | null;
  sonar: { baseline: string; gate: string | null; candidate: string } | null;
  evidence: { label: string; path: string; sha256: string }[];
  risks: string[]; actions: string[];
}
export interface ReportModel {
  schemaVersion: number;
  shift: {
    id: string; startedAt: string; endedAt: string | null; reason: string | null; windowSeconds: number; wallMs: number;
    executionMs: number; idleMs: number; downtimeMs: number; authorization: 'exact' | 'any' | 'monitoring';
    limits: { maxJobs: number; maxRetries: number; maxModelRequests: number; jobTimeoutSeconds: number; discoverySeconds: number };
    polls: { count: number; errors: number; firstAt: string | null; lastAt: string | null; maxGapMs: number | null };
  };
  totals: { repositories: number; discovered: number; processed: number; repaired: number; healthy: number; unresolved: number; notSelected: number;
    failuresEliminated: number; testsBefore: { passed: number; total: number }; testsAfter: { passed: number; total: number } };
  model: { observed: number; charged: number; ceiling: number; attemptsWithoutCount: number };
  recovery: { interruptions: number; resumes: number; events: { at: string; kind: string; pr: number | null; repository: string | null }[] };
  repositories: { name: string; discovered: number; processed: number; repaired: number; healthy: number; unresolved: number; notSelected: number }[];
  prs: ReportPr[];
  notSelected: { repository: string; number: number; title: string; headSha: string; reason: string }[];
  notReached: { repository: string; number: number; title: string; headSha: string; reason: string }[];
  timeline: { at: string; text: string }[];
  summary: string; limitations: string[]; nextActions: string[];
  sonarConfigured: boolean;
  source: { briefSha256: string };
}

/** Plain-language reasons for outcome codes. Unknown codes become words; raw codes stay out of the main text. */
const REASONS: Record<string, string> = {
  repair_validated: 'Repair validated by the original tests', already_passing: 'Original tests already passed',
  shift_stop_requested: 'Shift stopped before this PR finished', stop_requested: 'Stopped by the operator', duration_elapsed: 'Shift window complete',
  shift_job_timeout: 'Job time limit reached', shift_model_budget_exhausted: 'Model budget exhausted', model_budget_exhausted: 'Model budget exhausted',
  shift_retry_limit: 'Retry limit reached', pr_revision_changed: 'PR changed after it was authorized', not_processed: 'Not reached in this shift',
  unfinished: 'Did not finish', worker_interrupted: 'Interrupted', needs_human_review: 'Needs human review', review_rejected: 'Reviewer rejected the patch',
  validation_failed: 'Patch did not pass the original tests', test_inventory_changed: 'Test inventory changed', dependency_install_failed: 'Dependencies could not be installed',
  test_results_unavailable: 'Test results unavailable', test_confinement_unavailable: 'Sandbox unavailable', tirion_failed: 'Specialist could not complete',
  tirion_access_denied: 'Model provider refused access', invalid_output: 'Specialist output was invalid', proposal_out_of_scope: 'Patch touched files outside the policy',
  proposal_no_changes: 'No change was proposed', proposal_diff_too_large: 'Patch was too large', external_workflow_failed: 'Workflow failed',
  pr_not_authorized: 'Not selected for this shift', untrusted_pr_head: 'Fork PR: never run',
};
export const reasonText = (code: string | null | undefined) => !code ? 'Unknown' : REASONS[code] ??
  (code.endsWith('_indeterminate') ? 'Needs human review' : (code.replace(/[^a-z_]/gi, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) || 'Unknown'));

/** Text from repositories and models is untrusted: drop control characters and any absolute machine path. */
export const clean = (value: unknown, max = 4000) => String(value ?? '')
  .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, '')
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
  .replace(/(?:\/(?:Users|home|private|var\/folders|tmp))\/[^\s'"`)]+/g, '<path>').slice(0, max);

const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const readJson = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; } };
const readLines = <T>(path: string): T[] => {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap((line) => { try { return line.trim() ? [JSON.parse(line) as T] : []; } catch { return []; } });
};

export function parseFailure(text: string): ReportFailure {
  const lines = clean(text).split('\n');
  const error = lines.slice(1).find((line) => line.trim() && !/^\s*at /.test(line) && !/^-+$/.test(line.trim()));
  return { name: lines[0]?.trim() || 'Unnamed test', error: error?.trim().slice(0, 240) ?? null };
}

function tests(results: TestRun[] | undefined): ReportTest[] {
  return (results ?? []).map((run) => ({ script: clean(run.script, 80), total: run.total, failed: run.failed, pending: run.pending,
    passed: Math.max(0, run.total - run.failed - run.pending), status: run.status, inventory: run.inventory ?? null }));
}

export function diffStats(patch: string) {
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\//gm)].map((match) => match[1]!);
  let additions = 0, deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { files, additions, deletions };
}

function publicationFor(root: string) {
  const path = join(root, '.tywin', 'publication', 'operations.sqlite');
  if (!existsSync(path)) return () => null;
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare("SELECT job_id, payload FROM operations WHERE action='publish'").all() as { job_id: number; payload: string }[];
      const byJob = new Map(rows.map((row) => { const op = JSON.parse(row.payload); return [row.job_id, { state: String(op.state), commitSha: op.commitSha ?? null, at: op.finishedAt ?? op.requestedAt ?? null }]; }));
      return (jobId: number) => byJob.get(jobId) ?? null;
    } finally { db.close(); }
  } catch { return () => ({ state: 'unknown', commitSha: null, at: null }); }
}

const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

function prFrom(root: string, entry: Processed, events: ShiftEvent[], publication: ReturnType<typeof publicationFor>): ReportPr {
  const { job } = entry;
  const runId = job.runId && validRunId(job.runId) ? job.runId : null;
  const dir = runId ? join(root, '.tywin', runId) : null;
  const report = dir ? readJson<{ baseline?: TestRun[]; validation?: TestRun[]; sonar?: { baseline: { status: string; gate: string | null }; candidate: string } }>(join(dir, 'report.json')) : null;
  const baseline = (entry.baseline?.length ? entry.baseline : report?.baseline ?? []) as TestRun[];
  const validation = (entry.validation?.length ? entry.validation : report?.validation ?? []) as TestRun[];
  const before = tests(baseline), after = tests(validation);
  const failedBefore = before.reduce((sum, run) => sum + run.failed, 0), failedAfter = after.reduce((sum, run) => sum + run.failed, 0);
  const repaired = entry.diff !== null && job.status === 'repaired';
  const healthy = job.status === 'healthy';
  const diffPath = dir && repaired ? join(dir, 'repair.diff') : null;
  const diff = diffPath && existsSync(diffPath) ? readFileSync(diffPath, 'utf8') : null;
  const findings = new Map(entry.findings.map((finding) => [finding.role, finding.output as unknown]));
  const investigator = findings.get('investigator') as { rootCause?: string; evidence?: string[]; repairGuidance?: string } | undefined;
  const engineer = findings.get('repair_engineer') as { path: string }[] | { edits?: { path: string }[] } | undefined;
  const reviewer = findings.get('reviewer') as { verdict?: string; findings?: string[] } | undefined;
  const edits = Array.isArray(engineer) ? engineer : engineer?.edits;
  const runEvents = dir ? readLines<ShiftEvent & { role?: string; attempt?: number; status?: string }>(join(dir, 'events.jsonl')) : [];
  const starts = runEvents.filter((event) => event.kind === 'agent.attempt.started');
  const specialists = starts.map((start) => {
    const finish = runEvents.find((event) => event.kind === 'agent.attempt.finished' && event.role === start.role && event.attempt === start.attempt && event.timestamp >= start.timestamp);
    return { role: String(start.role), attempt: Number(start.attempt ?? 1), startedAt: start.timestamp, finishedAt: finish?.timestamp ?? null,
      durationMs: finish ? Date.parse(finish.timestamp) - Date.parse(start.timestamp) : null, status: finish ? String(finish.status ?? 'finished') : 'no finish recorded' };
  });
  const checkpointRows = dir ? readLines<{ checkpoint: { phase: string; createdAt: string } }>(join(dir, 'checkpoints.jsonl')) : [];
  const last = checkpointRows.at(-1)?.checkpoint;
  const jobEvents = events.filter((event) => event.jobId === job.id);
  const recovery = [...jobEvents.filter((event) => ['job.interrupted', 'job.recovered'].includes(event.kind)),
    ...runEvents.filter((event) => event.kind === 'run.resuming')].map((event) => ({ at: event.timestamp, kind: event.kind })).sort((a, b) => a.at.localeCompare(b.at));
  const modelRequests = { reserved: jobEvents.filter((event) => event.kind === 'model.reserved').reduce((sum, event) => sum + Number(event.data?.cap ?? 0), 0),
    observed: jobEvents.filter((event) => event.kind === 'model.observed').reduce((sum, event) => sum + Number(event.data?.steps ?? 0), 0) };
  const inventories = (runs: ReportTest[]) => runs.map((run) => `${run.script}:${run.inventory}:${run.total}`).join('|');
  const inventoryUnchanged = before.length && after.length ? inventories(before) === inventories(after) : null;
  const evidence = dir ? ['report.json', 'repair.diff', 'events.jsonl', 'checkpoints.jsonl'].filter((name) => existsSync(join(dir, name)))
    .map((name) => ({ label: name, path: `.tywin/${runId}/${name}`, sha256: sha256(join(dir, name)) })) : [];
  const result: ReportPr['result'] = repaired ? 'repaired' : healthy ? 'healthy' : 'unresolved';
  const outcome = entry.outcome ?? job.outcome ?? (entry.settled ? 'unknown' : 'unfinished');
  const pub = publication(job.id);
  const risks: string[] = [], actions: string[] = [];
  if (result === 'repaired') {
    risks.push('Validated against the repository\u2019s original tests only; behaviour those tests do not cover is unverified.');
    if (!pub || pub.state !== 'succeeded') risks.push('The patch is unapplied: the pull request still contains the original defect.');
    actions.push('Review the diff and the Reviewer\u2019s findings.', pub?.state === 'succeeded' ? 'Review and merge the published commit on GitHub.' : 'If you accept it, use Approve & Commit, then merge on GitHub yourself.');
    if (reviewer?.findings?.some((item) => /non-blocking/i.test(item))) actions.push('Address the Reviewer\u2019s non-blocking notes.');
  } else if (result === 'healthy') {
    actions.push('No repair needed. Review and merge the PR through your normal process.');
  } else {
    risks.push(`Unresolved: ${reasonText(outcome)}. No verified patch exists for this revision.`);
    actions.push(outcome.includes('stop') || outcome === 'unfinished' ? 'Authorize this PR again in a future shift.' : 'Inspect the evidence and decide whether to fix it manually or retry in a new shift.');
  }
  if (pub?.state === 'uncertain' || pub?.state === 'submitted') actions.push('Reconcile the uncertain publication on GitHub before trying again.');
  return {
    repository: job.repository, number: job.number, title: clean(job.title, 300), url: `https://github.com/${job.repository}/pull/${job.number}`,
    baseSha: job.baseSha, headSha: job.headSha, jobId: job.id, runId, result, outcome, reason: reasonText(outcome), attempts: entry.attempts, current: job.current,
    startedAt: jobEvents.find((event) => event.kind === 'job.started')?.timestamp ?? null,
    settledAt: jobEvents.filter((event) => event.kind === 'job.settled').at(-1)?.timestamp ?? null,
    tests: { before, after, inventoryUnchanged },
    failingBefore: baseline.flatMap((run) => run.failures ?? []).map(parseFailure), failingBeforeTotal: failedBefore,
    failingAfter: validation.flatMap((run) => run.failures ?? []).map(parseFailure), failingAfterTotal: failedAfter,
    failuresEliminated: repaired ? Math.max(0, failedBefore - failedAfter) : 0,
    investigator: investigator ? { rootCause: clean(investigator.rootCause), evidence: (investigator.evidence ?? []).map((item) => clean(item, 1200)), guidance: clean(investigator.repairGuidance) } : null,
    repairEngineer: edits ? { edits: edits.map((edit) => ({ path: clean(edit.path, 300) })) } : null,
    reviewer: reviewer ? { verdict: clean(reviewer.verdict, 40), findings: (reviewer.findings ?? []).map((item) => clean(item, 1200)) } : null,
    diff: diff === null ? null : clean(diff, 400_000), diffStats: diff === null ? null : diffStats(diff),
    specialists, modelRequests, checkpoints: { count: checkpointRows.length, resumes: runEvents.filter((event) => event.kind === 'run.resuming').length,
      lastPhase: last?.phase ?? null, lastAt: last?.createdAt ?? null },
    recovery, publication: pub,
    sonar: report?.sonar ? { baseline: report.sonar.baseline.status, gate: report.sonar.baseline.gate, candidate: report.sonar.candidate } : null,
    evidence, risks, actions,
  };
}

export function buildReportModel(root: string, shiftId: string): ReportModel {
  const directory = join(root, '.tywin', 'shifts', shiftId);
  const briefPath = join(directory, 'brief.json');
  const brief = readJson<MorningBrief>(briefPath);
  const state = readJson<ShiftState>(join(directory, 'state.json'));
  if (!brief || !state || brief.shiftId !== shiftId || state.id !== shiftId) throw new Error('report_evidence_missing');
  const events = readLines<ShiftEvent>(join(directory, 'events.jsonl'));
  const publication = publicationFor(root);
  const prs = brief.repositories.flatMap((group) => group.processed.map((entry) => prFrom(root, entry, events, publication)));
  const notSelected = brief.unresolved.filter(({ outcome }) => SKIPPED_OUTCOMES.has(outcome))
    .map(({ job, outcome }) => ({ repository: job.repository, number: job.number, title: clean(job.title, 300), headSha: job.headSha, reason: reasonText(outcome) }));
  const processedIds = new Set(prs.map((pr) => pr.jobId));
  const notReached = brief.unresolved.filter(({ job, outcome }) => !SKIPPED_OUTCOMES.has(outcome) && !processedIds.has(job.id))
    .map(({ job, outcome }) => ({ repository: job.repository, number: job.number, title: clean(job.title, 300), headSha: job.headSha, reason: reasonText(outcome) }));
  const polls = events.filter((event) => event.kind === 'repository.discovered');
  const pollTimes = [...new Set(polls.map((event) => event.timestamp.slice(0, 19)))].map((time) => Date.parse(`${time}Z`)).sort((a, b) => a - b);
  const gaps = pollTimes.slice(1).map((time, index) => time - pollTimes[index]!);
  const recoveryEvents = brief.recovery.map((event) => ({ at: event.timestamp, kind: event.kind, pr: event.prNumber, repository: event.repository }));
  const resumesInRuns = prs.reduce((sum, pr) => sum + pr.checkpoints.resumes, 0);
  const sum = (runs: ReportTest[][], key: 'passed' | 'total') => runs.flat().reduce((total, run) => total + run[key], 0);
  const repaired = prs.filter((pr) => pr.result === 'repaired');
  const totals = {
    repositories: brief.repositories.length, discovered: brief.repositories.reduce((total, group) => total + group.discovered.length, 0),
    processed: prs.length, repaired: repaired.length, healthy: prs.filter((pr) => pr.result === 'healthy').length,
    unresolved: prs.filter((pr) => pr.result === 'unresolved').length + notReached.length, notSelected: notSelected.length,
    failuresEliminated: repaired.reduce((total, pr) => total + pr.failuresEliminated, 0),
    testsBefore: { passed: sum(prs.map((pr) => pr.tests.before), 'passed'), total: sum(prs.map((pr) => pr.tests.before), 'total') },
    testsAfter: { passed: sum(repaired.map((pr) => pr.tests.after), 'passed'), total: sum(repaired.map((pr) => pr.tests.after), 'total') },
  };
  const endedAt = brief.endedAt ?? (state.endedAt ? new Date(state.endedAt).toISOString() : null);
  const wallMs = endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(brief.startedAt)) : brief.timing.executionMs + brief.timing.idleMs;
  const interruptions = recoveryEvents.filter((event) => event.kind === 'job.interrupted').length;
  const resumes = recoveryEvents.filter((event) => event.kind !== 'job.interrupted').length + resumesInRuns;
  const model = { observed: brief.modelRequests.observed, charged: brief.modelRequests.budgetCharged, ceiling: brief.modelRequests.ceiling,
    attemptsWithoutCount: brief.modelRequests.attemptsWithoutCount };
  const authorization = state.config.authorizedPullRequests === undefined ? 'any' : state.config.authorizedPullRequests.length ? 'exact' : 'monitoring';
  const repoNames = plural(totals.repositories, 'repository', 'repositories');
  const sentences: string[] = [];
  if (!totals.processed) {
    sentences.push(authorization === 'monitoring' || totals.notSelected >= totals.discovered
      ? `Monitoring only: Tywin watched ${plural(totals.discovered, 'pull request')} across ${repoNames} and was not asked to repair any.`
      : `Tywin watched ${plural(totals.discovered, 'pull request')} across ${repoNames}. No authorized pull request needed new work.`);
  } else if (totals.repaired) {
    sentences.push(`Tywin verified ${plural(totals.repaired, 'repair')} across ${repoNames}, eliminating ${plural(totals.failuresEliminated, 'failing test')}.`);
  } else if (totals.healthy === totals.processed) {
    sentences.push(`Tywin checked ${plural(totals.processed, 'pull request')} across ${repoNames}; all already passed, so no repair was needed.`);
  } else {
    sentences.push(`Tywin worked on ${plural(totals.processed, 'pull request')} across ${repoNames} and verified no repair.`);
  }
  if (totals.healthy && totals.healthy !== totals.processed) sentences.push(`${plural(totals.healthy, 'pull request')} already passed and needed no change.`);
  if (interruptions || resumes) sentences.push(`It recovered from ${plural(Math.max(interruptions, 1), 'interruption')} using saved checkpoints.`);
  if (totals.processed) sentences.push(totals.unresolved ? `${plural(totals.unresolved, 'pull request')} ${totals.unresolved === 1 ? 'needs' : 'need'} your attention.` : 'Nothing needs your attention.');
  if (totals.notSelected) sentences.push(`${plural(totals.notSelected, 'pull request')} ${totals.notSelected === 1 ? 'was' : 'were'} not selected for repair.`);
  const limitations = [
    'Repairs are validated by re-running each repository\u2019s original test suite in a macOS sandbox, not by a SonarQube quality gate.',
    repaired.some((pr) => pr.publication?.state === 'succeeded') ? 'Merging remains a manual step on GitHub.' : 'Patches are unapplied: nothing was published or merged.',
  ];
  if (!prs.some((pr) => pr.sonar)) limitations.push('No SonarQube analysis was configured for these repositories, so no candidate SonarQube verification was performed.');
  else limitations.push('SonarQube evidence covers the pull-request baseline only; repaired candidates were not re-scanned.');
  if (prs.some((pr) => pr.failingBefore.length < pr.failingBeforeTotal)) limitations.push('Only the first recorded failing tests are named; totals cover all tests.');
  if (model.attemptsWithoutCount) limitations.push(`${plural(model.attemptsWithoutCount, 'model attempt')} reported no request count and kept its maximum charge.`);
  const nextActions: string[] = [];
  if (totals.repaired) nextActions.push(`Review ${plural(totals.repaired, 'verified patch', 'verified patches')} and approve the ones you accept with Approve & Commit.`);
  if (totals.unresolved) nextActions.push(`Look into ${plural(totals.unresolved, 'unresolved pull request')}; the engineering report explains each one.`);
  if (totals.notSelected && !totals.processed) nextActions.push('Authorize the pull requests you want repaired in the next shift.');
  if (model.ceiling && model.charged >= model.ceiling) nextActions.push('Raise the model budget if more pull requests should be repaired.');
  if (!nextActions.length) nextActions.push('No action needed.');
  const timeline: { at: string; text: string }[] = [{ at: brief.startedAt, text: 'Shift started' }];
  for (const event of events) {
    if (event.kind === 'job.started') timeline.push({ at: event.timestamp, text: `PR #${event.prNumber} started` });
    if (event.kind === 'job.settled') timeline.push({ at: event.timestamp, text: `PR #${event.prNumber} settled: ${reasonText(String(event.data?.outcome ?? ''))}` });
    if (event.kind === 'job.interrupted') timeline.push({ at: event.timestamp, text: `PR #${event.prNumber} interrupted` });
    if (event.kind === 'shift.recovered') timeline.push({ at: event.timestamp, text: 'Shift resumed after downtime' });
  }
  if (endedAt) timeline.push({ at: endedAt, text: `Shift ended: ${reasonText(brief.reason)}` });
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    shift: { id: shiftId, startedAt: brief.startedAt, endedAt, reason: brief.reason ?? null, windowSeconds: state.config.durationSeconds, wallMs,
      executionMs: brief.timing.executionMs, idleMs: brief.timing.idleMs, downtimeMs: brief.timing.downtimeMs, authorization,
      limits: { maxJobs: state.config.maxJobs, maxRetries: state.config.maxRetries, maxModelRequests: state.config.maxModelRequests,
        jobTimeoutSeconds: state.config.jobTimeoutSeconds, discoverySeconds: state.config.discoverySeconds },
      polls: { count: polls.length, errors: polls.filter((event) => event.data?.error).length, firstAt: polls[0]?.timestamp ?? null,
        lastAt: polls.at(-1)?.timestamp ?? null, maxGapMs: gaps.length ? Math.max(...gaps) : null } },
    totals, model,
    recovery: { interruptions, resumes, events: recoveryEvents },
    repositories: brief.repositories.map((group) => {
      const mine = prs.filter((pr) => pr.repository === group.repository);
      return { name: group.repository, discovered: group.discovered.length, processed: mine.length, repaired: mine.filter((pr) => pr.result === 'repaired').length,
        healthy: mine.filter((pr) => pr.result === 'healthy').length,
        unresolved: mine.filter((pr) => pr.result === 'unresolved').length + notReached.filter((pr) => pr.repository === group.repository).length,
        notSelected: notSelected.filter((pr) => pr.repository === group.repository).length };
    }),
    prs, notSelected, notReached, timeline: timeline.sort((a, b) => a.at.localeCompare(b.at)),
    summary: sentences.join(' '), limitations, nextActions,
    sonarConfigured: prs.some((pr) => pr.sonar !== null),
    source: { briefSha256: sha256(briefPath) },
  };
}

/** Compact machine-readable summary of a report: every number the PDFs show, without diffs or failure text. */
export function reportSummary(model: ReportModel) {
  return {
    schemaVersion: model.schemaVersion, generatedFrom: { shiftId: model.shift.id, briefSha256: model.source.briefSha256 },
    shift: model.shift, totals: model.totals, modelRequests: model.model, recovery: model.recovery, repositories: model.repositories,
    pullRequests: model.prs.map((pr) => ({
      repository: pr.repository, number: pr.number, title: pr.title, url: pr.url, baseSha: pr.baseSha, headSha: pr.headSha, runId: pr.runId,
      result: pr.result, outcome: pr.outcome, reason: pr.reason, attempts: pr.attempts,
      tests: { before: pr.tests.before, after: pr.tests.after, inventoryUnchanged: pr.tests.inventoryUnchanged },
      failingBefore: pr.failingBeforeTotal, failingAfter: pr.failingAfterTotal, failuresEliminated: pr.failuresEliminated,
      diff: pr.diffStats, specialists: pr.specialists, modelRequests: pr.modelRequests, checkpoints: pr.checkpoints,
      publication: pr.publication ?? { state: 'not_published' }, sonar: pr.sonar,
    })),
    notSelected: model.notSelected, notReached: model.notReached, summary: model.summary, limitations: model.limitations, nextActions: model.nextActions,
  };
}
