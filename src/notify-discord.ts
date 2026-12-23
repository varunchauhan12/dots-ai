/**
 * Discord adapter for the Execute Webhook endpoint:
 * POST /api/webhooks/{webhook.id}/{webhook.token}?wait=true with a JSON body containing one embed.
 * https://docs.discord.com/developers/resources/webhook#execute-webhook
 *
 * The webhook URL is a credential. It is read once from the backend environment, never logged, never
 * persisted and never returned by the API. Only a masked label (last four digits of the webhook ID) leaves
 * this module.
 */
import type { BriefNotifier, BriefSummary, NotificationChannelStatus, SendResult, TestTotals } from './notify-contract.ts';

const HOSTS = new Set(['discord.com', 'discordapp.com']);
const PATH = /^\/api(?:\/v\d{1,2})?\/webhooks\/(\d{17,20})\/([A-Za-z0-9_-]{20,200})$/;
/** Connection errors raised before any request bytes could reach the destination. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

export const MAX_ATTEMPTS = 3;

export type DiscordConfig =
  | { state: 'not_configured' }
  | { state: 'invalid' }
  | { state: 'valid'; url: URL; webhookId: string; includeRepositories: boolean };

export function discordConfig(env: NodeJS.ProcessEnv = process.env): DiscordConfig {
  const raw = env.TYWIN_DISCORD_WEBHOOK_URL?.trim();
  if (!raw) return { state: 'not_configured' };
  let url: URL;
  try { url = new URL(raw); } catch { return { state: 'invalid' }; }
  const match = PATH.exec(url.pathname);
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname) || url.port || url.username || url.password || url.search || url.hash || !match) {
    return { state: 'invalid' };
  }
  const include = env.TYWIN_DISCORD_INCLUDE_REPOSITORIES?.trim().toLowerCase();
  return { state: 'valid', url, webhookId: match[1]!, includeRepositories: include === '1' || include === 'true' };
}

export const maskWebhook = (webhookId: string) => `Discord webhook ••••${webhookId.slice(-4)}`;

export function discordStatus(config: DiscordConfig): NotificationChannelStatus {
  return {
    channel: 'discord', configured: config.state !== 'not_configured', valid: config.state === 'valid',
    destination: config.state === 'valid' ? maskWebhook(config.webhookId) : null,
    includesRepositories: config.state === 'valid' && config.includeRepositories, maxAttempts: MAX_ATTEMPTS,
  };
}

/** Tywin's muted gold accent (#D5BC86). */
const ACCENT = 0xd5bc86;
/** Discord embed limits: https://docs.discord.com/developers/resources/message#embed-object-embed-limits */
export const EMBED_LIMITS = { title: 256, description: 4096, fields: 25, fieldName: 256, fieldValue: 1024, footer: 2048, total: 6000 } as const;

const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
/** Repository labels are validated names or `repository-N`; escape Markdown so a name can never format the message. */
const name = (label: string) => label.replace(/[^\w./-]/g, '').slice(0, 100).replace(/([_*~`|>\\])/g, '\\$1') || 'repository';
/** Identifiers in the footer: characters outside the identifier set are dropped. */
const id = (value: string) => value.replace(/[^\w.:-]/g, '').slice(0, 100);

/** Exact, compact durations: seconds for short shifts, minutes and seconds under an hour, hours and minutes above. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) { const rest = seconds % 60; return `${Math.floor(seconds / 60)}m${rest ? ` ${rest}s` : ''}`; }
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** A ten-cell text bar, rendered in a monospace span so it aligns on desktop and mobile. */
export function bar(value: number, total: number, cells = 10): string {
  const filled = total > 0 ? Math.min(cells, Math.max(0, Math.round((value / total) * cells))) : 0;
  return `\`${'█'.repeat(filled)}${'░'.repeat(cells - filled)}\``;
}

/** Plain-language reasons for genuine unresolved outcomes. Unknown codes are shown as words, never raw. */
const REASONS: Record<string, string> = {
  shift_stop_requested: 'shift stopped before it finished', stop_requested: 'shift stopped before it finished',
  shift_job_timeout: 'job time limit reached', shift_model_budget_exhausted: 'model budget exhausted', model_budget_exhausted: 'model budget exhausted',
  shift_retry_limit: 'retry limit reached', pr_revision_changed: 'PR changed after it was authorized', not_processed: 'not reached in this shift',
  unfinished: 'did not finish', worker_interrupted: 'interrupted', needs_human_review: 'needs human review',
  review_rejected: 'Reviewer rejected the patch', validation_failed: 'patch did not pass the tests', test_inventory_changed: 'test inventory changed',
  dependency_install_failed: 'dependencies could not be installed', test_results_unavailable: 'test results unavailable',
  test_confinement_unavailable: 'sandbox unavailable', tirion_failed: 'specialist could not complete', tirion_access_denied: 'model provider refused access',
  invalid_output: 'specialist output was invalid', proposal_out_of_scope: 'patch touched files outside the policy',
  proposal_no_changes: 'no change was proposed', proposal_diff_too_large: 'patch was too large', external_workflow_failed: 'workflow failed',
};
/** How a shift ended, for the footer. */
const ENDINGS: Record<string, string> = { duration_elapsed: 'window complete', stop_requested: 'stopped by operator' };
const reason = (outcome: string) => REASONS[outcome] ?? (outcome.endsWith('_indeterminate') ? 'needs human review' :
  outcome.replace(/[^a-z_]/gi, '').replace(/_/g, ' ').toLowerCase().slice(0, 60) || 'unresolved');

function testLine(label: string, totals: TestTotals, empty = 'not recorded'): string {
  if (totals.jobs === 0 || totals.jobs === totals.notRecorded) return `${label}  ${empty}`;
  const total = totals.passed + totals.failed + totals.pending;
  return `${label}  ${bar(totals.passed, total)}  ${totals.passed}/${total} passing${totals.failed ? ` · ${totals.failed} failing` : ''}`;
}

function executiveSummary(s: BriefSummary): string {
  const { verifiedRepairs, healthy, unresolved, skipped, failuresEliminated, processed, discovered } = s.totals;
  const repos = plural(s.repositories.length, 'repository', 'repositories');
  const recovered = Object.entries(s.recovery).filter(([kind]) => kind !== 'job.interrupted').reduce((sum, [, count]) => sum + count, 0);
  const sentences: string[] = [];
  if (processed === 0) {
    // Authorized PRs that were already settled with the same revision are not rerun, so "not asked" is only true when every PR was skipped.
    sentences.push(skipped >= discovered
      ? `Monitoring only: Tywin watched ${plural(discovered, 'PR')} across ${repos} for ${formatDuration(s.wallMs)} and was not asked to repair any.`
      : `Tywin watched ${plural(discovered, 'PR')} across ${repos} for ${formatDuration(s.wallMs)}. No authorized PR needed new work.`);
  } else if (verifiedRepairs > 0) {
    sentences.push(`Tywin verified **${plural(verifiedRepairs, 'repair')}** across ${repos}, eliminating ${plural(failuresEliminated, 'failing test')}.`);
  } else if (healthy === processed) {
    sentences.push(`Tywin checked ${plural(processed, 'PR')} across ${repos}. ${processed === 1 ? 'It' : 'All of them'} already passed, so no repair was needed.`);
  } else {
    sentences.push(`Tywin worked on ${plural(processed, 'PR')} across ${repos} and verified no repair.`);
  }
  if (healthy && healthy !== processed) sentences.push(`${plural(healthy, 'PR')} already passed and needed no change.`);
  if (recovered) sentences.push(`It recovered from ${plural(s.recovery['job.interrupted'] ?? recovered, 'interruption')} without repeating completed work.`);
  if (processed > 0) sentences.push(unresolved ? `${plural(unresolved, 'PR')} ${unresolved === 1 ? 'needs' : 'need'} your attention.` : 'Nothing needs your attention.');
  if (skipped) sentences.push(`${plural(skipped, 'PR')} ${skipped === 1 ? 'was' : 'were'} not selected for repair.`);
  return sentences.join(' ');
}

function nextActions(s: BriefSummary): string[] {
  const actions: string[] = [];
  if (s.totals.verifiedRepairs) actions.push(`Review ${plural(s.totals.verifiedRepairs, 'verified patch', 'verified patches')} in Repair Review, then Approve & Commit the ones you accept.`);
  if (s.totals.unresolved) actions.push(`Look into ${plural(s.totals.unresolved, 'unresolved PR')} before the next shift.`);
  if (s.model.attemptsWithoutCount) actions.push('Check provider usage: some model attempts reported no count.');
  if (!s.totals.processed && s.totals.discovered && s.totals.skipped >= s.totals.discovered) actions.push('Authorize the PRs you want repaired when you start the next shift.');
  if (!actions.length) actions.push('No action needed.');
  return actions.slice(0, 3);
}

function recoveryText(s: BriefSummary): string {
  const interrupted = s.recovery['job.interrupted'] ?? 0;
  const resumed = (s.recovery['run.resuming'] ?? 0) + (s.recovery['job.recovered'] ?? 0) + (s.recovery['shift.recovered'] ?? 0);
  if (!interrupted && !resumed) return 'No interruptions';
  return [interrupted && plural(interrupted, 'interruption'), resumed && `${resumed} resumed from checkpoint`].filter(Boolean).join(' · ');
}

function sonarText(s: BriefSummary): string {
  const { sonar } = s;
  const gate = Object.entries(sonar.gates).filter(([key, count]) => count && key !== 'unknown').map(([key, count]) => `${key} ${count}`).join(' · ');
  const stale = sonar.baseline.stale + sonar.baseline.unavailable + sonar.baseline.unknown;
  return `Baseline ${sonar.baseline.current} current${stale ? ` · ${stale} not current` : ''}${gate ? ` · gate ${gate}` : ''}\n` +
    `Repaired candidates are test-verified, not re-scanned`;
}

function repositoryLine(repo: BriefSummary['repositories'][number]): string {
  const parts = [repo.verifiedRepairs && `${repo.verifiedRepairs} repaired`, repo.healthy && `${repo.healthy} healthy`,
    repo.unresolved && `${repo.unresolved} unresolved`, repo.skipped && `${repo.skipped} not selected`].filter(Boolean);
  return `**${name(repo.label)}** · ${parts.length ? parts.join(' · ') : `${plural(repo.discovered, 'PR')} watched`}`;
}

type Field = { name: string; value: string; inline?: boolean };
/** Whole lines only, never cut mid-line, with an accurate "+N more" count for whatever does not fit. */
function lines(items: string[], omitted = 0, max: number = EMBED_LIMITS.fieldValue): string {
  const shown: string[] = [];
  for (const [index, item] of items.entries()) {
    const rest = items.length - index - 1 + omitted;
    const suffix = rest ? `\n+${rest} more` : '';
    if ([...shown, item].join('\n').length + suffix.length > max) break;
    shown.push(item);
  }
  const more = items.length - shown.length + omitted;
  return shown.join('\n') + (more ? `${shown.length ? '\n' : ''}+${more} more` : '');
}
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const embedSize = (embed: { title: string; description: string; fields: Field[]; footer: { text: string } }) =>
  embed.title.length + embed.description.length + embed.footer.text.length + embed.fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0);

/** The Discord payload: one rich embed built only from BriefSummary counts, labels and outcome codes. */
export function discordPayload(summary: BriefSummary) {
  const s = summary;
  const model = `${s.model.observed} of ${s.model.ceiling}`;
  const fields: Field[] = [
    { name: 'Verified repairs', value: `**${s.totals.verifiedRepairs}**`, inline: true },
    { name: 'Tests fixed', value: `**${s.totals.failuresEliminated}**`, inline: true },
    { name: 'Healthy PRs', value: `**${s.totals.healthy}**`, inline: true },
    { name: 'Duration', value: `**${formatDuration(s.wallMs)}**`, inline: true },
    { name: 'Model requests', value: `**${model}**`, inline: true },
    { name: 'Not selected', value: `**${s.totals.skipped}**`, inline: true },
  ];
  if (s.totals.processed) {
    fields.push({ name: 'Tests before → after', value: `${testLine('Before', s.tests.before)}\n` +
      testLine('After ', s.tests.after, s.totals.verifiedRepairs || s.totals.unresolved ? 'not recorded' : 'no patch needed') });
  }
  if (s.repositories.length) {
    fields.push({ name: 'Repositories', value: lines(s.repositories.slice(0, 6).map(repositoryLine), Math.max(0, s.repositories.length - 6)) });
  }
  if (s.unresolved.length) {
    fields.push({ name: 'Needs attention', value: lines(s.unresolved.map((item) => `**${name(item.label)}** #${item.pr} · ${reason(item.outcome)}`), s.unresolvedOmitted) });
  }
  const budget = s.model.ceiling > 0 ? `${bar(s.model.charged, s.model.ceiling)} ${Math.round((s.model.charged / s.model.ceiling) * 100)}% used · ${s.model.charged} of ${s.model.ceiling} charged`
    : 'Model calls disabled for this shift (ceiling 0)';
  fields.push(
    { name: 'Model budget', value: budget + (s.model.attemptsWithoutCount ? `\n${plural(s.model.attemptsWithoutCount, 'attempt')} without a count` : ''), inline: true },
    { name: 'Recovery', value: recoveryText(s), inline: true },
    // Optional integration: reported only when a repository actually has SonarQube evidence.
    ...(s.sonar.jobsWithEvidence ? [{ name: 'SonarQube', value: sonarText(s), inline: true }] : []),
    { name: 'Next', value: nextActions(s).map((action) => `• ${action}`).join('\n') },
  );
  const embed = {
    title: 'Your Morning Brief',
    description: clip(executiveSummary(s), EMBED_LIMITS.description),
    color: ACCENT,
    timestamp: s.endedAt,
    fields: fields.slice(0, EMBED_LIMITS.fields).map((field) => ({ ...field, name: clip(field.name, EMBED_LIMITS.fieldName), value: clip(field.value, EMBED_LIMITS.fieldValue) })),
    footer: { text: clip(`Tywin AI · ${id(s.shiftId)} · ${ENDINGS[s.reason ?? ''] ?? `ended: ${reason(s.reason ?? 'unknown')}`} · counts only, no code, diffs, test output or PR titles`, EMBED_LIMITS.footer) },
  };
  // Stay inside the 6000-character total by dropping the least important detail first.
  for (const drop of ['Repositories', 'Needs attention', 'Tests before → after']) {
    if (embedSize(embed) <= EMBED_LIMITS.total) break;
    const field = embed.fields.find((item) => item.name === drop);
    if (field) field.value = clip(field.value, Math.max(40, field.value.length - (embedSize(embed) - EMBED_LIMITS.total)));
  }
  return {
    username: 'Tywin',
    // Never ping anyone, whatever the content contains.
    allowed_mentions: { parse: [] as string[] },
    embeds: [embed],
  };
}

function retryAfterMs(response: Response, body: unknown): number | null {
  const fromBody = (body as { retry_after?: unknown } | null)?.retry_after;
  if (typeof fromBody === 'number' && Number.isFinite(fromBody) && fromBody >= 0) return Math.ceil(fromBody * 1000);
  const header = Number(response.headers.get('retry-after'));
  return Number.isFinite(header) && header >= 0 ? Math.ceil(header * 1000) : null;
}

export function discordNotifier(config: Extract<DiscordConfig, { state: 'valid' }>, options: { request?: typeof fetch; timeoutMs?: number } = {}): BriefNotifier {
  const request = options.request ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const target = new URL(config.url.href);
  target.searchParams.set('wait', 'true');
  return {
    channel: 'discord',
    destination: maskWebhook(config.webhookId),
    includeRepositories: config.includeRepositories,
    async send(summary, signal): Promise<SendResult> {
      const timeout = AbortSignal.timeout(timeoutMs);
      let response: Response;
      try {
        response = await request(target, {
          method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(discordPayload(summary)),
        });
      } catch (error) {
        // Never keep the error itself: undici messages can include the request URL.
        const failure = error as { name?: string; code?: string; cause?: { code?: string } };
        const errorCode = failure.cause?.code ?? failure.code;
        if (errorCode && NOT_SENT.has(errorCode)) return { kind: 'not_delivered', outcome: 'not_sent', httpStatus: null, retryAfterMs: null };
        if (failure.name === 'TimeoutError' || failure.name === 'AbortError') return { kind: 'ambiguous', outcome: 'timeout_ambiguous', httpStatus: null };
        return { kind: 'ambiguous', outcome: 'connection_ambiguous', httpStatus: null };
      }
      const status = response.status;
      let body: unknown = null;
      try { body = status === 204 ? null : await response.json(); } catch { body = null; }
      if (status >= 200 && status < 300) {
        const id = (body as { id?: unknown } | null)?.id;
        return { kind: 'delivered', httpStatus: status, messageId: typeof id === 'string' && /^\d{17,20}$/.test(id) ? id : null };
      }
      if (status === 429) return { kind: 'not_delivered', outcome: 'rate_limited', httpStatus: status, retryAfterMs: retryAfterMs(response, body) };
      if (status >= 500) return { kind: 'ambiguous', outcome: 'server_error_ambiguous', httpStatus: status };
      return { kind: 'rejected', httpStatus: status };
    },
  };
}
