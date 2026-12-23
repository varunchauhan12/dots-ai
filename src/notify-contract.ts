/**
 * Channel-neutral notification contract. Adapters (Discord today; Slack or email later) receive only a
 * BriefSummary: counts, status codes and, when the operator allows it, repository identifiers. They never
 * see PR titles, source code, diffs, raw test output, specialist text or SonarQube finding paths.
 */
export type NotificationChannel = 'discord';

/** `delivered`, `ambiguous` and `rejected` are final. `failed` is final once the attempt limit is reached. */
export type DeliveryStatus = 'pending' | 'sending' | 'delivered' | 'ambiguous' | 'rejected' | 'failed';

export type AttemptOutcome =
  | 'in_flight' // Persisted before the request; a crash leaves this behind.
  | 'delivered'
  | 'rate_limited' // 429: the destination refused the request; known not delivered.
  | 'not_sent' // The connection was never established; known not delivered.
  | 'rejected' // Other 4xx: permanent, never retried.
  | 'server_error_ambiguous' // 5xx: the destination may have posted the message.
  | 'timeout_ambiguous'
  | 'connection_ambiguous'
  | 'interrupted_ambiguous'; // A process stopped while a request was in flight.

export interface DeliveryAttempt { at: string; outcome: AttemptOutcome; httpStatus: number | null }

export interface DeliveryRecord {
  channel: NotificationChannel;
  /** Masked, non-secret destination label, e.g. "Discord webhook ••••1234". */
  destination: string;
  status: DeliveryStatus;
  attempts: DeliveryAttempt[];
  /** SHA-256 of the persisted brief.json that was sent. */
  briefDigest: string | null;
  messageId: string | null;
  deliveredAt: string | null;
  updatedAt: string;
  /** Machine-readable detail for `failed`, e.g. `attempt_limit_reached` or `retry_after_exceeds_limit`. */
  reason?: string;
}

/** Persisted at `.tywin/shifts/<id>/notifications.json`. Shifts started before this feature have no file. */
export interface ShiftNotifications {
  schemaVersion: 1;
  shiftId: string;
  eligible: true;
  enrolledAt: string;
  deliveries: Partial<Record<NotificationChannel, DeliveryRecord>>;
  /** Set when the brief was published but no valid destination was configured. */
  skipped?: { reason: 'not_configured'; at: string };
}

export interface ShiftNotificationView {
  shiftId: string;
  /** False for shifts that started before notifications existed; they are never notified automatically. */
  eligible: boolean;
  enrolledAt: string | null;
  deliveries: DeliveryRecord[];
  skipped: ShiftNotifications['skipped'] | null;
}

export interface NotificationChannelStatus {
  channel: NotificationChannel;
  /** The backend environment sets a destination for this channel. */
  configured: boolean;
  /** The destination passed validation. An invalid destination is never used. */
  valid: boolean;
  destination: string | null;
  /** Repository names are sent only when the operator explicitly allows it for this destination. */
  includesRepositories: boolean;
  maxAttempts: number;
}

export interface TestTotals { jobs: number; notRecorded: number; scripts: number; passed: number; failed: number; pending: number; unavailable: number }

export interface BriefSummary {
  shiftId: string;
  reason: string | null;
  startedAt: string;
  endedAt: string;
  /** Configured shift window. */
  windowSeconds: number;
  /** Wall-clock time from start to end, including downtime. */
  wallMs: number;
  /** Time a scheduler process was running the shift (execution + idle). */
  runtimeMs: number;
  executionMs: number;
  idleMs: number;
  downtimeMs: number;
  repositories: { label: string; discovered: number; processed: number; healthy: number; verifiedRepairs: number; unresolved: number; skipped: number }[];
  /**
   * `unresolved` counts genuine follow-up only. PRs the shift was not authorized to repair (not selected, or a fork
   * head that is never run) are counted in `skipped` and are not failures. `failuresEliminated` is the drop in
   * failing tests across verified repairs.
   */
  totals: { discovered: number; processed: number; healthy: number; verifiedRepairs: number; unresolved: number; skipped: number; failuresEliminated: number };
  /** Genuine unresolved PRs only, at most 10, ordered as in the brief. */
  unresolved: { label: string; pr: number; outcome: string }[];
  unresolvedOmitted: number;
  tests: { before: TestTotals; after: TestTotals };
  recovery: Record<string, number>;
  sonar: {
    jobsWithEvidence: number;
    jobsWithoutConfiguration: number;
    baseline: { current: number; stale: number; unavailable: number; unknown: number };
    gates: { OK: number; ERROR: number; WARN: number; NONE: number; unknown: number };
    /** Repaired candidates are never quality-gate verified by Tywin. */
    candidatesNotAnalyzed: number;
  };
  model: { observed: number; charged: number; ceiling: number; attemptsWithoutCount: number };
}

export type SendResult =
  | { kind: 'delivered'; httpStatus: number; messageId: string | null }
  | { kind: 'not_delivered'; outcome: 'rate_limited' | 'not_sent'; httpStatus: number | null; retryAfterMs: number | null }
  | { kind: 'rejected'; httpStatus: number }
  | { kind: 'ambiguous'; outcome: 'server_error_ambiguous' | 'timeout_ambiguous' | 'connection_ambiguous'; httpStatus: number | null };

/** The only interface the scheduler depends on. */
export interface BriefNotifier {
  readonly channel: NotificationChannel;
  readonly destination: string;
  /** Explicit operator authorization to send repository identifiers to this destination. */
  readonly includeRepositories: boolean;
  send(summary: BriefSummary, signal?: AbortSignal): Promise<SendResult>;
}
