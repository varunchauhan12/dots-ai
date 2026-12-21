import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson, readJson, validRunId } from './recovery.ts';
import type { TestResult } from './external-tests.ts';
import type { RepairReport } from './queue-contract.ts';
import { sonarSummary } from './sonar-contract.ts';
import type { SonarEvidence } from './sonar-contract.ts';
import type { ShiftEvent, ShiftState } from './shift-contract.ts';
import { revisionRejection } from './shift-state.ts';
import type { ShiftStorage } from './shift-state.ts';

function optional<T>(path: string) { return existsSync(path) ? readJson<T>(path) : undefined; }
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replace(/[\\`*_{}\[\]()#+!|]/g, '\\$&').replace(/[\r\n]+/g, ' ');

export function writeBrief(root: string, storage: ShiftStorage, state: ShiftState) {
  const directory = storage.path(state.id);
  const eventFile = join(directory, 'events.jsonl');
  const recovery = existsSync(eventFile) ? readFileSync(eventFile, 'utf8').split('\n').flatMap((line) => {
    if (!line) return [];
    try {
      const event = JSON.parse(line) as ShiftEvent;
      return ['shift.recovered', 'job.recovered', 'job.interrupted'].includes(event.kind) ? [event] : [];
    } catch { return []; } // A killed process can leave a partial JSONL line.
  }) : [];
  const repositories = [...new Set([...state.config.repositories, ...state.discovered.map((job) => job.repository)])].map((repository) => ({
    repository, discovered: state.discovered.filter((job) => job.repository === repository),
    processed: state.jobs.filter(({ job }) => job.repository === repository).map((entry) => {
      const runId = entry.job.runId;
      const dir = runId && validRunId(runId) ? join(root, '.tywin', runId) : undefined;
      const report = dir ? optional<RepairReport>(join(dir, 'report.json')) : undefined;
      const tests = (stage: string) => dir ? optional<{ results: TestResult[] }>(join(dir, `${stage}-tests.json`))?.results ?? [] : [];
      const findings = dir ? ['investigator', 'repair_engineer', 'reviewer'].flatMap((role) => {
        const name = `handoff-${role}.json`;
        const artifact = optional<{ output: unknown; sonar?: SonarEvidence }>(join(dir, name));
        return artifact ? [{ role, artifact: `../../${runId}/${name}`, output: artifact.output, ...(artifact.sonar ? { sonar: artifact.sonar } : {}) }] : [];
      }) : [];
      const diff = dir && report?.diff === 'repair.diff' && entry.job.status === 'repaired' && entry.job.current && existsSync(join(dir, 'repair.diff'))
        ? `../../${runId}/repair.diff` : null;
      return { ...entry, baseline: report?.baseline ?? tests('baseline'), validation: report?.validation ?? tests('validation'), findings, diff, ...(report?.sonar ? { sonar: report.sonar } : {}) };
    }),
  }));
  const brief = { schemaVersion: 1, shiftId: state.id, startedAt: new Date(state.startedAt).toISOString(),
    endedAt: state.endedAt === undefined ? null : new Date(state.endedAt).toISOString(), reason: state.reason,
    timing: { executionMs: state.executionMs, idleMs: state.idleMs, downtimeMs: state.downtimeMs },
    unresolved: repositories.flatMap(({ discovered, processed }) => {
      const attempted = new Map(processed.map((entry) => [entry.job.id, entry]));
      return [...discovered.flatMap((job) => {
        if (attempted.has(job.id)) return [];
        const rejection = revisionRejection(state.config, job);
        if (!rejection && ['healthy', 'repaired'].includes(job.status)) return [];
        return [{ job, outcome: rejection ?? job.outcome ?? 'not_processed' }];
      }),
      ...processed.filter(({ job, settled }) => !settled || !job.current || !['healthy', 'repaired'].includes(job.status))
        .map((entry) => ({ job: entry.job, outcome: entry.outcome ?? 'unfinished' }))];
    }),
    modelRequests: { observed: state.observedRequests, budgetCharged: state.reservedRequests,
      attemptsWithoutCount: state.unobservedAttempts, ceiling: state.config.maxModelRequests }, repositories, recovery };
  atomicJson(join(directory, 'brief.json'), brief);
  const path = join(directory, 'brief.md');
  writeFileSync(`${path}.tmp`, renderBrief(brief), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  return brief;
}

export type MorningBrief = ReturnType<typeof writeBrief>;

export function renderBrief(brief: MorningBrief): string {
  const markdown = [`# Morning brief: ${brief.shiftId}`, '', `Ended: ${brief.reason ?? 'running'}`,
    `Execution: ${brief.timing.executionMs} ms · Idle: ${brief.timing.idleMs} ms · Downtime: ${brief.timing.downtimeMs} ms`,
    `Model requests: ${brief.modelRequests.observed} observed; ${brief.modelRequests.budgetCharged}/${brief.modelRequests.ceiling} charged; ${brief.modelRequests.attemptsWithoutCount} attempts without a count.`];
  for (const group of brief.repositories) {
    markdown.push('', `## ${escape(group.repository)}`, `Discovered revisions: ${group.discovered.length}; selected jobs: ${group.processed.length}.`);
    for (const pr of group.discovered) markdown.push(`- Discovered #${pr.number}: ${escape(pr.title)} (${pr.headSha.slice(0, 8)}) — ${pr.status}`);
    for (const entry of group.processed) {
      const tests = (results: TestResult[]) => results.length ? results.map(({ script, status, total, failed, pending }) =>
        `${escape(script)}: ${status}; ${total} total, ${failed} failed, ${pending} pending`).join('; ') : 'not recorded';
      markdown.push(`- Job ${entry.job.id}, PR #${entry.job.number}: ${entry.job.status}${entry.job.current ? '' : ' (historical)'} — ${escape(entry.outcome ?? 'unresolved')}`,
        `  - Before: ${tests(entry.baseline)}`, `  - After: ${tests(entry.validation)}`);
      for (const finding of entry.findings) {
        const output = finding.output as { rootCause?: string; findings?: string[]; edits?: unknown[] } | null;
        const summary = output?.rootCause ?? output?.findings?.join('; ') ?? (output?.edits ? `${output.edits.length} proposed edits` : 'see artifact');
        markdown.push(`  - [${finding.role}](${finding.artifact}): ${escape(summary)}`);
      }
      if (entry.sonar) {
        markdown.push(`  - ${escape(sonarSummary(entry.sonar))}`);
        for (const finding of entry.sonar.baseline.findings) {
          markdown.push(`    - ${escape(finding.rule)} · ${escape(finding.path)}${finding.line ? `:${finding.line}` : ''}: ${escape(finding.message)}`);
        }
      }
      if (entry.diff) markdown.push(`  - [Verified, unapplied repair](${entry.diff})`);
    }
  }
  markdown.push('', '## Unresolved', ...brief.unresolved.map(({ job, outcome }) =>
    `- ${escape(job.repository)} #${job.number}: ${escape(outcome)}`));
  markdown.push('', '## Recovery', ...brief.recovery.map((event) => `- ${event.timestamp}: ${event.kind}${event.jobId ? ` (job ${event.jobId})` : ''}`));
  return `${markdown.join('\n')}\n`;
}
