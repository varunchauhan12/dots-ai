/**
 * Morning brief delivery. The scheduler calls `deliver` after a shift's brief has been persisted; this module
 * owns eligibility, per-channel delivery state, the cumulative attempt limit and crash recovery. Adapters only
 * send. Delivery problems are recorded here and never propagate to the shift, its jobs or its brief.
 *
 * Retry rule: only attempts known not to have been delivered (429, or no connection) are retried. Timeouts,
 * resets and 5xx responses may have posted the message, so they are recorded as ambiguous and never resent.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  BriefNotifier, BriefSummary, DeliveryRecord, NotificationChannelStatus, SendResult, ShiftNotifications, ShiftNotificationView, TestTotals,
} from './notify-contract.ts';
import { discordConfig, discordNotifier, discordStatus, MAX_ATTEMPTS } from './notify-discord.ts';
import { atomicJson, readJson } from './recovery.ts';
import type { TestResult } from './external-tests.ts';
import type { MorningBrief } from './shift-brief.ts';
import type { ShiftState } from './shift-contract.ts';

export const NOTIFICATIONS_FILE = 'notifications.json';
const FINAL = new Set(['delivered', 'ambiguous', 'rejected']);
const MAX_RETRY_AFTER_MS = 30_000;

export function configuredNotifiers(env: NodeJS.ProcessEnv = process.env): BriefNotifier[] {
  const config = discordConfig(env);
  return config.state === 'valid' ? [discordNotifier(config)] : [];
}

export function notificationStatus(env: NodeJS.ProcessEnv = process.env): NotificationChannelStatus[] {
  return [discordStatus(discordConfig(env))];
}

function totals(entries: { results: TestResult[] }[]): TestTotals {
  const sum: TestTotals = { jobs: entries.length, notRecorded: 0, scripts: 0, passed: 0, failed: 0, pending: 0, unavailable: 0 };
  for (const { results } of entries) {
    if (!results.length) { sum.notRecorded++; continue; }
    for (const result of results) {
      sum.scripts++;
      if (result.status === 'unavailable') { sum.unavailable++; continue; }
      sum.failed += result.failed;
      sum.pending += result.pending;
      sum.passed += Math.max(0, result.total - result.failed - result.pending);
    }
  }
  return sum;
}

/** Revisions a shift was not authorized to repair. Expected by design, never a failed repair. */
export const SKIPPED_OUTCOMES: ReadonlySet<string> = new Set(['pr_not_authorized', 'untrusted_pr_head']);

/** Builds the only data an adapter receives. Repository names appear only with explicit authorization. */
export function briefSummary(brief: MorningBrief, state: ShiftState, includeRepositories: boolean): BriefSummary {
  const names = brief.repositories.map((group) => group.repository);
  const label = (name: string) => includeRepositories ? name : `repository-${names.indexOf(name) + 1}`;
  const processed = brief.repositories.flatMap((group) => group.processed);
  const skipped = brief.unresolved.filter(({ outcome }) => SKIPPED_OUTCOMES.has(outcome));
  const genuine = brief.unresolved.filter(({ outcome }) => !SKIPPED_OUTCOMES.has(outcome));
  const unresolvedIn = (name: string) => genuine.filter(({ job }) => job.repository === name).length;
  const skippedIn = (name: string) => skipped.filter(({ job }) => job.repository === name).length;
  const failed = (results: { failed: number }[]) => results.reduce((sum, result) => sum + result.failed, 0);
  const failuresEliminated = processed.filter((entry) => entry.diff !== null)
    .reduce((sum, entry) => sum + Math.max(0, failed(entry.baseline) - failed(entry.validation)), 0);
  const recovery: Record<string, number> = {};
  for (const event of brief.recovery) recovery[event.kind] = (recovery[event.kind] ?? 0) + 1;
  const sonar: BriefSummary['sonar'] = { jobsWithEvidence: 0, jobsWithoutConfiguration: 0,
    baseline: { current: 0, stale: 0, unavailable: 0, unknown: 0 }, gates: { OK: 0, ERROR: 0, WARN: 0, NONE: 0, unknown: 0 }, candidatesNotAnalyzed: 0 };
  for (const entry of processed) {
    if (!entry.sonar) { sonar.jobsWithoutConfiguration++; continue; }
    sonar.jobsWithEvidence++;
    sonar.baseline[entry.sonar.baseline.status]++;
    sonar.gates[entry.sonar.baseline.gate ?? 'unknown']++;
    if (entry.sonar.candidate === 'not_analyzed') sonar.candidatesNotAnalyzed++;
  }
  const endedAt = brief.endedAt ?? new Date(state.endedAt ?? state.lastSeen).toISOString();
  return {
    shiftId: brief.shiftId, reason: brief.reason ?? null, startedAt: brief.startedAt, endedAt,
    windowSeconds: state.config.durationSeconds, wallMs: Math.max(0, Date.parse(endedAt) - Date.parse(brief.startedAt)),
    runtimeMs: brief.timing.executionMs + brief.timing.idleMs, ...brief.timing,
    repositories: brief.repositories.map((group) => ({ label: label(group.repository), discovered: group.discovered.length,
      processed: group.processed.length, healthy: group.processed.filter(({ job }) => job.status === 'healthy').length,
      verifiedRepairs: group.processed.filter((entry) => entry.diff !== null).length, unresolved: unresolvedIn(group.repository),
      skipped: skippedIn(group.repository) })),
    totals: { discovered: brief.repositories.reduce((sum, group) => sum + group.discovered.length, 0), processed: processed.length,
      healthy: processed.filter(({ job }) => job.status === 'healthy').length, verifiedRepairs: processed.filter((entry) => entry.diff !== null).length,
      unresolved: genuine.length, skipped: skipped.length, failuresEliminated },
    unresolved: genuine.slice(0, 10).map(({ job, outcome }) => ({ label: label(job.repository), pr: job.number, outcome })),
    unresolvedOmitted: Math.max(0, genuine.length - 10),
    tests: { before: totals(processed.map((entry) => ({ results: entry.baseline }))), after: totals(processed.map((entry) => ({ results: entry.validation }))) },
    recovery, sonar,
    model: { observed: brief.modelRequests.observed, charged: brief.modelRequests.budgetCharged, ceiling: brief.modelRequests.ceiling,
      attemptsWithoutCount: brief.modelRequests.attemptsWithoutCount },
  };
}

export function notificationView(shiftId: string, record: ShiftNotifications | null): ShiftNotificationView {
  if (!record || record.eligible !== true || record.shiftId !== shiftId) return { shiftId, eligible: false, enrolledAt: null, deliveries: [], skipped: null };
  return { shiftId, eligible: true, enrolledAt: record.enrolledAt, deliveries: Object.values(record.deliveries), skipped: record.skipped ?? null };
}

export function createNotifications(options: {
  path: (shiftId: string) => string;
  notifiers: readonly BriefNotifier[];
  clock: { now(): number; sleep(ms: number): Promise<void> };
  maxAttempts?: number;
  maxRetryAfterMs?: number;
}) {
  const { path, notifiers, clock } = options;
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? MAX_RETRY_AFTER_MS;
  const iso = () => new Date(clock.now()).toISOString();
  const file = (shiftId: string) => join(path(shiftId), NOTIFICATIONS_FILE);

  function read(shiftId: string): ShiftNotifications | null {
    if (!existsSync(file(shiftId))) return null;
    const record = readJson<ShiftNotifications>(file(shiftId));
    return record?.eligible === true && record.shiftId === shiftId ? record : null;
  }

  /** A request that was in flight when its process stopped may have been delivered: never resend it. */
  function recoverInFlight(record: ShiftNotifications) {
    let changed = false;
    for (const delivery of Object.values(record.deliveries)) {
      if (delivery?.status !== 'sending') continue;
      const last = delivery.attempts.at(-1);
      if (last?.outcome === 'in_flight') last.outcome = 'interrupted_ambiguous';
      delivery.status = 'ambiguous';
      delivery.updatedAt = iso();
      changed = true;
    }
    return changed;
  }

  async function deliverOne(record: ShiftNotifications, save: () => void, notifier: BriefNotifier, brief: MorningBrief, state: ShiftState, digest: string) {
    const now = iso();
    const delivery: DeliveryRecord = record.deliveries[notifier.channel] ??= { channel: notifier.channel, destination: notifier.destination,
      status: 'pending', attempts: [], briefDigest: null, messageId: null, deliveredAt: null, updatedAt: now };
    if (FINAL.has(delivery.status)) return;
    if (delivery.attempts.length >= maxAttempts) {
      delivery.status = 'failed';
      delivery.reason = 'attempt_limit_reached';
      delivery.updatedAt = now;
      save();
      return;
    }
    const summary = briefSummary(brief, state, notifier.includeRepositories);
    for (;;) {
      const attempt = { at: iso(), outcome: 'in_flight' as DeliveryRecord['attempts'][number]['outcome'], httpStatus: null as number | null };
      delivery.attempts.push(attempt);
      delivery.status = 'sending';
      delivery.destination = notifier.destination;
      delivery.briefDigest = digest;
      delete delivery.reason;
      delivery.updatedAt = attempt.at;
      save(); // Intent first: a crash from here on is recorded as ambiguous, not retried.
      let result: SendResult;
      try { result = await notifier.send(summary); }
      catch { result = { kind: 'ambiguous', outcome: 'connection_ambiguous', httpStatus: null }; }
      attempt.httpStatus = result.httpStatus;
      delivery.updatedAt = iso();
      if (result.kind === 'delivered') {
        attempt.outcome = 'delivered';
        delivery.status = 'delivered';
        delivery.messageId = result.messageId;
        delivery.deliveredAt = delivery.updatedAt;
      } else if (result.kind === 'rejected') {
        attempt.outcome = 'rejected';
        delivery.status = 'rejected';
        delivery.reason = `http_${result.httpStatus}`;
      } else if (result.kind === 'ambiguous') {
        attempt.outcome = result.outcome;
        delivery.status = 'ambiguous';
      } else {
        attempt.outcome = result.outcome;
        delivery.status = 'failed';
        const wait = result.retryAfterMs ?? 1000 * 2 ** (delivery.attempts.length - 1);
        delivery.reason = delivery.attempts.length >= maxAttempts ? 'attempt_limit_reached' : wait > maxRetryAfterMs ? 'retry_after_exceeds_limit' : result.outcome;
        save();
        if (delivery.reason !== result.outcome) return;
        await clock.sleep(wait);
        continue;
      }
      save();
      return;
    }
  }

  return {
    read,
    /** Marks a newly started shift as eligible. Shifts without this record are historical and never notified. */
    enroll(shiftId: string) {
      const record: ShiftNotifications = { schemaVersion: 1, shiftId, eligible: true, enrolledAt: iso(), deliveries: {} };
      atomicJson(file(shiftId), record);
      return record;
    },
    /** Delivers the persisted brief of an ended, eligible shift once per channel. Never throws. */
    async deliver(state: ShiftState): Promise<ShiftNotifications | null> {
      try {
        const record = read(state.id);
        if (!record) return null;
        const save = () => atomicJson(file(state.id), record);
        if (recoverInFlight(record)) save();
        if (state.endedAt === undefined) return record;
        const briefFile = join(path(state.id), 'brief.json');
        if (!existsSync(briefFile)) return record;
        const text = readFileSync(briefFile, 'utf8');
        const brief = JSON.parse(text) as MorningBrief;
        if (brief.shiftId !== state.id || brief.endedAt === null) return record;
        const digest = createHash('sha256').update(text).digest('hex');
        if (!notifiers.length) {
          if (!Object.keys(record.deliveries).length) {
            record.skipped = { reason: 'not_configured', at: iso() };
            save();
          }
          return record;
        }
        delete record.skipped;
        for (const notifier of notifiers) await deliverOne(record, save, notifier, brief, state, digest);
        return record;
      } catch {
        return null; // Delivery bookkeeping must never fail a completed shift.
      }
    },
  };
}
