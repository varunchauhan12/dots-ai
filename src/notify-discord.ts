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
const GOLD = 0xd6bc87;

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

/** Identifiers and codes only; anything else is dropped. Wrapped in inline code so Markdown cannot apply. */
const code = (value: string | number) => `\`${String(value).replace(/[^\w./#:-]/g, '').slice(0, 100) || '?'}\``;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return `${Math.max(0, Math.round(ms / 1000))}s`;
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`;
}

function tests(label: string, totals: TestTotals) {
  if (totals.jobs === totals.notRecorded) return `${label}: not recorded`;
  const parts = [`${totals.passed} passed`, `${totals.failed} failed`];
  if (totals.pending) parts.push(`${totals.pending} pending`);
  if (totals.unavailable) parts.push(`${plural(totals.unavailable, 'script')} unavailable`);
  if (totals.notRecorded) parts.push(`${totals.notRecorded} not recorded`);
  return `${label}: ${parts.join(' · ')}`;
}

/** Field values are capped at Discord's 1024-character limit; the embed total stays far below 6000. */
const clip = (text: string, max = 1024) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function discordPayload(summary: BriefSummary) {
  const s = summary;
  const fields: { name: string; value: string; inline?: boolean }[] = [
    { name: 'Duration', value: `${formatDuration(s.wallMs)} wall clock (window ${formatDuration(s.windowSeconds * 1000)})\n` +
      `Runtime ${formatDuration(s.runtimeMs)}: ${formatDuration(s.executionMs)} executing, ${formatDuration(s.idleMs)} idle` +
      (s.downtimeMs ? `\nDowntime ${formatDuration(s.downtimeMs)}` : '') },
    { name: 'Pull requests', value: `${s.totals.processed} processed of ${s.totals.discovered} discovered\n` +
      `${s.totals.healthy} healthy · ${s.totals.verifiedRepairs} verified repairs · ${s.totals.unresolved} unresolved` },
    { name: 'Repositories', value: s.repositories.length ? s.repositories.slice(0, 8).map((repo) =>
      `${code(repo.label)} ${repo.processed} processed · ${repo.healthy} healthy · ${repo.verifiedRepairs} repaired · ${repo.unresolved} unresolved`).join('\n') +
      (s.repositories.length > 8 ? `\n+${s.repositories.length - 8} more` : '') : 'None' },
    { name: 'Unresolved', value: s.unresolved.length ? s.unresolved.map((item) => `${code(item.label)} PR ${code(`#${item.pr}`)} ${code(item.outcome)}`).join('\n') +
      (s.unresolvedOmitted ? `\n+${s.unresolvedOmitted} more` : '') : 'None' },
    { name: 'Tests (before → after)', value: `${tests('Before', s.tests.before)}\n${tests('After', s.tests.after)}` },
    { name: 'Recovery', value: Object.keys(s.recovery).length
      ? Object.entries(s.recovery).map(([kind, count]) => `${code(kind)} × ${count}`).join('\n') : 'No interruptions or recoveries recorded' },
    { name: 'SonarQube', value: s.sonar.jobsWithEvidence === 0 ? 'No SonarQube evidence for processed jobs' :
      `Baseline: ${s.sonar.baseline.current} current · ${s.sonar.baseline.stale} stale · ${s.sonar.baseline.unavailable} unavailable · ${s.sonar.baseline.unknown} revision unknown\n` +
      `Baseline gate: ${Object.entries(s.sonar.gates).filter(([, count]) => count).map(([gate, count]) => `${gate} ${count}`).join(' · ') || 'none'}\n` +
      `Repaired candidates: ${s.sonar.candidatesNotAnalyzed} not analyzed (test-verified only)` },
    { name: 'Model requests', value: `${s.model.observed} observed · ${s.model.charged}/${s.model.ceiling} charged` +
      (s.model.attemptsWithoutCount ? ` · ${plural(s.model.attemptsWithoutCount, 'attempt')} without a count` : '') },
  ];
  return {
    username: 'Tywin',
    // Never ping anyone, whatever the content contains.
    allowed_mentions: { parse: [] as string[] },
    embeds: [{
      title: 'Tywin morning brief',
      description: `Shift ${code(s.shiftId)} ended: ${code(s.reason ?? 'unknown')}`,
      color: GOLD,
      timestamp: s.endedAt,
      fields: fields.map((field) => ({ ...field, value: clip(field.value) })),
      footer: { text: 'Counts and status codes only. No code, diffs, test output, PR titles or specialist text.' },
    }],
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
