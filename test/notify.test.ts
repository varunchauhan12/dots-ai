import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createApi } from '../src/api.ts';
import type { BriefNotifier, SendResult, ShiftNotifications } from '../src/notify-contract.ts';
import { discordConfig, discordNotifier, discordPayload, discordStatus } from '../src/notify-discord.ts';
import { briefSummary, notificationStatus } from '../src/notify.ts';
import type { Job } from '../src/queue-contract.ts';
import { createShift } from '../src/shift.ts';
import type { ShiftQueue } from '../src/shift.ts';
import { shiftStorage } from '../src/shift-state.ts';
import { writeBrief } from '../src/shift-brief.ts';

// A syntactically valid, fake webhook. It is never contacted: every request goes to a mock.
const WEBHOOK_ID = '123456789012345678';
const WEBHOOK_TOKEN = 'fixture-webhook-token_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwx';
const WEBHOOK_URL = `https://discord.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`;
const API_TOKEN = 'n'.repeat(40);
const runId = 'run-22222222-2222-2222-2222-222222222222';
const config = { repositories: ['example/one'], durationSeconds: 4, discoverySeconds: 2, jobTimeoutSeconds: 4, maxJobs: 1, maxRetries: 1, maxModelRequests: 3 };
const job: Job = { id: 9, repository: 'example/one', repositoryId: 1, number: 42, title: 'Private PR title', baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40), headRepositoryId: 1, status: 'queued', current: true, runId: null, outcome: null, updatedAt: new Date(0).toISOString() };
const sonar = { baseline: { project: { projectKey: 'example_one' }, status: 'current', expectedRevision: 'b'.repeat(40), analyzedRevision: 'b'.repeat(40),
  analysisId: 'AX1', analyzedAt: '2026-12-20T00:00:00Z', gate: 'ERROR', findingsStatus: 'available',
  findings: [{ rule: 'ts:S1', path: 'src/private/finding-path.ts', line: 3, message: 'Private finding message' }] },
candidate: 'not_analyzed', testVerified: true, qualityGateVerified: false };

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tywin-notify-'));
  roots.push(root);
  let time = Date.parse('2026-12-20T22:00:00.000Z');
  const sleeps: number[] = [];
  const clock = { now: () => time, sleep: async (ms: number) => { sleeps.push(ms); time += ms; } };
  const jobs = [{ ...job }];
  const status: ShiftQueue['status'] = async () => ({ jobs, repositories: [{ id: 1, name: job.repository, enabled: true,
    policy: { repository: '.', editable: ['src/'], tests: ['test'], install: false, loopback: false } }] });
  const discover = vi.fn(async () => [{ repository: job.repository, open: 1 }]);
  const dir = join(root, '.tywin', runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ diff: 'repair.diff', sonar,
    baseline: [{ script: 'test', total: 10, failed: 2, pending: 1, status: 'failed', failures: ['RAW TEST OUTPUT'] }],
    validation: [{ script: 'test', total: 10, failed: 0, pending: 0, status: 'passed' }] }));
  writeFileSync(join(dir, 'repair.diff'), '+const privateSourceCode = 1;\n');
  writeFileSync(join(dir, 'handoff-investigator.json'), JSON.stringify({ output: { rootCause: 'Private specialist text' } }));
  const work = vi.fn<ShiftQueue['work']>(async () => (jobs[0] = { ...job, runId, status: 'repaired', outcome: 'repair_validated' }));
  return { root, clock, sleeps, queue: { status, discover, work }, storage: shiftStorage(root) };
}

/** Records every request; responds with the queued results in order. */
function webhook(...responses: (Response | Error)[]) {
  const requests: { url: string; init: RequestInit }[] = [];
  const request = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init: init ?? {} });
    const next = responses.shift() ?? new Error('unexpected extra request');
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  const valid = discordConfig({ TYWIN_DISCORD_WEBHOOK_URL: WEBHOOK_URL });
  if (valid.state !== 'valid') throw new Error('fixture webhook must be valid');
  return { requests, notifier: discordNotifier(valid, { request }) };
}

const message = () => Response.json({ id: '987654321098765432', content: '' });
const limited = (seconds: number) => Response.json({ message: 'You are being rate limited.', retry_after: seconds, global: false }, { status: 429 });
const connection = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
const notificationsFile = (storage: ReturnType<typeof shiftStorage>, id: string) => join(storage.path(id), 'notifications.json');
const record = (storage: ReturnType<typeof shiftStorage>, id: string) => JSON.parse(readFileSync(notificationsFile(storage, id), 'utf8')) as ShiftNotifications;

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test('validates the operator-configured destination and exposes only a masked label', () => {
  expect(discordConfig({})).toEqual({ state: 'not_configured' });
  for (const bad of ['http://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(40), `https://evil.example/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`,
    `${WEBHOOK_URL}?thread_id=1`, `${WEBHOOK_URL}#x`, 'https://discord.com/api/channels/1/messages', `https://user:pw@discord.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`,
    'https://discord.com.evil.example/api/webhooks/123456789012345678/' + 'a'.repeat(40), 'not a url']) {
    expect(discordConfig({ TYWIN_DISCORD_WEBHOOK_URL: bad }).state).toBe('invalid');
  }
  expect(discordConfig({ TYWIN_DISCORD_WEBHOOK_URL: `https://discordapp.com/api/v10/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}` }).state).toBe('valid');
  const status = notificationStatus({ TYWIN_DISCORD_WEBHOOK_URL: WEBHOOK_URL, TYWIN_DISCORD_INCLUDE_REPOSITORIES: 'true' });
  expect(status).toEqual([{ channel: 'discord', configured: true, valid: true, destination: 'Discord webhook ••••5678', includesRepositories: true, maxAttempts: 3 }]);
  expect(JSON.stringify(status)).not.toContain(WEBHOOK_TOKEN);
  expect(discordStatus(discordConfig({ TYWIN_DISCORD_WEBHOOK_URL: 'https://evil.example/x' }))).toMatchObject({ configured: true, valid: false, destination: null });
});

test('delivers once after the brief is persisted, with counts and codes but no private content', async () => {
  const { root, clock, queue, storage } = fixture();
  const { requests, notifier } = webhook(message());
  const shift = createShift(root, queue, clock, [notifier]);
  const brief = await shift.start(config);
  expect(requests).toHaveLength(1);

  const [{ url, init }] = requests;
  expect(new URL(url).searchParams.get('wait')).toBe('true');
  expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
  const body = JSON.parse(String(init.body));
  expect(body.allowed_mentions).toEqual({ parse: [] });
  expect(body.embeds).toHaveLength(1);
  const embed = body.embeds[0];
  expect(embed.fields.length).toBeLessThanOrEqual(25);
  for (const field of embed.fields) expect(field.value.length).toBeLessThanOrEqual(1024);
  const total = [embed.title, embed.description, embed.footer.text, ...embed.fields.flatMap((field: { name: string; value: string }) => [field.name, field.value])].join('').length;
  expect(total).toBeLessThan(6000);
  const text = JSON.stringify(body);
  expect(embed.title).toBe('Your Morning Brief');
  expect(embed.fields).toEqual(expect.arrayContaining([{ name: 'Verified repairs', value: '**1**', inline: true },
    { name: 'Tests fixed', value: '**2**', inline: true }]));
  expect(text).toContain('7/10 passing · 2 failing');
  expect(text).toContain('10/10 passing');
  expect(text).toContain('Baseline 1 current');
  expect(text).toContain('Repaired candidates are test-verified, not re-scanned');
  expect(text).toContain(`${brief.modelRequests.budgetCharged} of 3 charged`);
  // Without explicit authorization, repositories are labelled, not named.
  expect(text).toContain('repository-1');
  for (const secret of ['example/one', 'Private PR title', 'privateSourceCode', 'Private specialist text', 'RAW TEST OUTPUT', 'finding-path', 'Private finding message']) {
    expect(text).not.toContain(secret);
  }

  const saved = record(storage, brief.shiftId);
  const digest = createHash('sha256').update(readFileSync(join(storage.path(brief.shiftId), 'brief.json'))).digest('hex');
  expect(saved.deliveries.discord).toMatchObject({ status: 'delivered', messageId: '987654321098765432', briefDigest: digest,
    destination: 'Discord webhook ••••5678', attempts: [{ outcome: 'delivered', httpStatus: 200 }] });

  // Resuming a completed shift republishes the brief but never sends it again.
  expect((await shift.resume(brief.shiftId)).shiftId).toBe(brief.shiftId);
  expect(requests).toHaveLength(1);
  expect(record(storage, brief.shiftId).deliveries.discord?.attempts).toHaveLength(1);
});

test('sends repository names only when the destination is explicitly authorized', async () => {
  const { root, clock, queue } = fixture();
  const authorized = discordConfig({ TYWIN_DISCORD_WEBHOOK_URL: WEBHOOK_URL, TYWIN_DISCORD_INCLUDE_REPOSITORIES: '1' });
  if (authorized.state !== 'valid') throw new Error('invalid fixture');
  const bodies: string[] = [];
  const request = (async (_url: string | URL | Request, init?: RequestInit) => { bodies.push(String(init?.body)); return message(); }) as typeof fetch;
  await createShift(root, queue, clock, [discordNotifier(authorized, { request })]).start(config);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain('example/one');
  expect(bodies[0]).not.toContain('Private PR title');
});

test('retries only known non-deliveries, honouring retry_after, within the attempt limit', async () => {
  const { root, clock, sleeps, queue, storage } = fixture();
  const { requests, notifier } = webhook(limited(1.5), connection('ECONNREFUSED'), message());
  const brief = await createShift(root, queue, clock, [notifier]).start(config);
  expect(requests).toHaveLength(3);
  expect(sleeps.slice(-2)).toEqual([1500, 2000]);
  expect(record(storage, brief.shiftId).deliveries.discord).toMatchObject({ status: 'delivered',
    attempts: [{ outcome: 'rate_limited', httpStatus: 429 }, { outcome: 'not_sent', httpStatus: null }, { outcome: 'delivered' }] });
});

test('enforces the cumulative attempt limit across process restarts', async () => {
  const { root, clock, queue, storage } = fixture();
  // A retry_after above the 30 s cap ends this process's attempts but leaves the delivery retryable.
  const first = webhook(limited(120));
  const brief = await createShift(root, queue, clock, [first.notifier]).start(config);
  expect(record(storage, brief.shiftId).deliveries.discord).toMatchObject({ status: 'failed', reason: 'retry_after_exceeds_limit' });

  const second = webhook(limited(120));
  await createShift(root, queue, clock, [second.notifier]).resume(brief.shiftId);
  const third = webhook(limited(0.1), limited(0.1));
  await createShift(root, queue, clock, [third.notifier]).resume(brief.shiftId);
  expect([first.requests.length, second.requests.length, third.requests.length]).toEqual([1, 1, 1]);
  expect(record(storage, brief.shiftId).deliveries.discord).toMatchObject({ status: 'failed', reason: 'attempt_limit_reached' });
  expect(record(storage, brief.shiftId).deliveries.discord?.attempts).toHaveLength(3);

  const fourth = webhook(message());
  await createShift(root, queue, clock, [fourth.notifier]).resume(brief.shiftId);
  expect(fourth.requests).toHaveLength(0);
});

test.each([
  ['5xx', () => new Response('upstream', { status: 503 }), 'server_error_ambiguous', 503],
  ['timeout', () => Object.assign(new Error('timed out'), { name: 'TimeoutError' }), 'timeout_ambiguous', null],
  ['reset', () => connection('ECONNRESET'), 'connection_ambiguous', null],
] as const)('records a %s as ambiguous and never resends it', async (_name, response, outcome, httpStatus) => {
  const { root, clock, queue, storage } = fixture();
  const { requests, notifier } = webhook(response(), message());
  const shift = createShift(root, queue, clock, [notifier]);
  const brief = await shift.start(config);
  await shift.resume(brief.shiftId);
  expect(requests).toHaveLength(1);
  expect(record(storage, brief.shiftId).deliveries.discord).toMatchObject({ status: 'ambiguous', attempts: [{ outcome, httpStatus }] });
});

test('treats permanent rejections as final without retrying', async () => {
  const { root, clock, queue, storage } = fixture();
  const { requests, notifier } = webhook(Response.json({ message: 'Unknown Webhook', code: 10015 }, { status: 404 }), message());
  const shift = createShift(root, queue, clock, [notifier]);
  const brief = await shift.start(config);
  await shift.resume(brief.shiftId);
  expect(requests).toHaveLength(1);
  expect(record(storage, brief.shiftId).deliveries.discord).toMatchObject({ status: 'rejected', reason: 'http_404' });
});

test('records a request in flight during a crash as ambiguous and does not resend it on recovery', async () => {
  const { root, clock, queue, storage } = fixture();
  let snapshot = '';
  const crashing: BriefNotifier = { channel: 'discord', destination: 'Discord webhook ••••5678', includeRepositories: false,
    async send(): Promise<SendResult> {
      // Capture what is on disk while the request is in flight, as a killed process would leave it.
      const id = readdirSync(join(root, '.tywin', 'shifts')).find((name) => name.startsWith('shift-'))!;
      snapshot = readFileSync(notificationsFile(storage, id), 'utf8');
      return { kind: 'delivered', httpStatus: 200, messageId: null };
    } };
  const brief = await createShift(root, queue, clock, [crashing]).start(config);
  expect(JSON.parse(snapshot).deliveries.discord).toMatchObject({ status: 'sending', attempts: [{ outcome: 'in_flight' }] });
  writeFileSync(notificationsFile(storage, brief.shiftId), snapshot); // The process "died" before recording the result.

  const { requests, notifier } = webhook(message());
  await createShift(root, queue, clock, [notifier]).resume(brief.shiftId);
  expect(requests).toHaveLength(0);
  expect(record(storage, brief.shiftId).deliveries.discord).toMatchObject({ status: 'ambiguous', attempts: [{ outcome: 'interrupted_ambiguous' }] });
});

test('a failing notifier never invalidates the completed shift, its jobs or its brief', async () => {
  const { root, clock, queue, storage } = fixture();
  const broken: BriefNotifier = { channel: 'discord', destination: 'Discord webhook ••••5678', includeRepositories: false,
    send: async () => { throw new Error('adapter bug'); } };
  const brief = await createShift(root, queue, clock, [broken]).start(config);
  expect(brief.repositories[0]?.processed[0]).toMatchObject({ job: { status: 'repaired' }, diff: `../../${runId}/repair.diff` });
  const saved = readFileSync(join(storage.path(brief.shiftId), 'brief.json'), 'utf8');
  expect(JSON.parse(saved)).toEqual(JSON.parse(JSON.stringify(brief)));
  expect(record(storage, brief.shiftId).deliveries.discord).toMatchObject({ status: 'ambiguous', attempts: [{ outcome: 'connection_ambiguous' }] });

  // Unreadable delivery state is also contained.
  writeFileSync(notificationsFile(storage, brief.shiftId), '{not json');
  await expect(createShift(root, queue, clock, [broken]).resume(brief.shiftId)).resolves.toMatchObject({ shiftId: brief.shiftId });
});

test('never notifies for historical shifts and records an unconfigured destination', async () => {
  const { root, clock, queue, storage } = fixture();
  const historical = storage.create(config, clock.now());
  Object.assign(historical, { endedAt: clock.now(), reason: 'duration_elapsed' });
  storage.save(historical);
  writeBrief(root, storage, historical);
  const { requests, notifier } = webhook(message());
  await createShift(root, queue, clock, [notifier]).resume(historical.id);
  expect(requests).toHaveLength(0);
  expect(existsSync(notificationsFile(storage, historical.id))).toBe(false);

  const unconfigured = await createShift(root, queue, clock, []).start(config);
  expect(record(storage, unconfigured.shiftId)).toMatchObject({ eligible: true, deliveries: {}, skipped: { reason: 'not_configured' } });
});

test('keeps the webhook credential out of every artifact and API response', async () => {
  const { root, clock, queue, storage } = fixture();
  const { notifier } = webhook(new Response('nope', { status: 500 }));
  const shift = createShift(root, queue, clock, [notifier]);
  const brief = await shift.start(config);
  for (const file of filesUnder(join(root, '.tywin'))) {
    const content = readFileSync(file);
    expect(content.includes(WEBHOOK_TOKEN), file).toBe(false);
    expect(content.includes(WEBHOOK_ID), file).toBe(false);
  }

  const api = createApi({ root, token: API_TOKEN, policies: new Map(), pollMs: 5, shift,
    queue: { status: queue.status, register: vi.fn(), setEnabled: vi.fn() } as never,
    notifications: notificationStatus({ TYWIN_DISCORD_WEBHOOK_URL: WEBHOOK_URL }) });
  const get = (path: string) => api.request(path, { headers: { Authorization: `Bearer ${API_TOKEN}` } });
  const status = await get('/api/notifications');
  const statusText = await status.text();
  expect(JSON.parse(statusText)).toEqual([expect.objectContaining({ configured: true, valid: true, destination: 'Discord webhook ••••5678' })]);
  const delivery = await get(`/api/shifts/${brief.shiftId}/notifications`);
  const deliveryText = await delivery.text();
  expect(JSON.parse(deliveryText)).toMatchObject({ eligible: true, deliveries: [{ channel: 'discord', status: 'ambiguous', attempts: [{ httpStatus: 500 }] }] });
  for (const text of [statusText, deliveryText]) {
    expect(text).not.toContain(WEBHOOK_TOKEN);
    expect(text).not.toContain(WEBHOOK_ID);
  }

  const historical = storage.create(config, clock.now());
  expect(await (await get(`/api/shifts/${historical.id}/notifications`)).json()).toEqual({ shiftId: historical.id, eligible: false, enrolledAt: null, deliveries: [], skipped: null });
  expect((await get('/api/shifts/shift-00000000-0000-4000-8000-000000000000/notifications')).status).toBe(404);
});

test('summarizes tests, recovery and SonarQube status from the persisted brief', () => {
  const { root, clock, storage } = fixture();
  const state = storage.create(config, clock.now());
  Object.assign(state, { endedAt: clock.now() + 3_600_000, reason: 'duration_elapsed', executionMs: 600_000, idleMs: 2_400_000, downtimeMs: 600_000,
    jobs: [{ job: { ...job, runId, status: 'repaired' }, attempts: 1, settled: true, outcome: 'repair_validated' }] });
  storage.save(state);
  storage.event(state, clock.now(), 'shift.recovered');
  storage.event(state, clock.now(), 'job.interrupted', job, { outcome: 'queue_busy' });
  const brief = writeBrief(root, storage, state);
  const summary = briefSummary(brief, state, false);
  expect(summary).toMatchObject({ wallMs: 3_600_000, runtimeMs: 3_000_000, downtimeMs: 600_000, recovery: { 'shift.recovered': 1, 'job.interrupted': 1 },
    sonar: { jobsWithEvidence: 1, baseline: { current: 1 }, gates: { ERROR: 1 }, candidatesNotAnalyzed: 1 } });
  const text = JSON.stringify(discordPayload(summary));
  const embed = discordPayload(summary).embeds[0]!;
  expect(embed.fields.find((field) => field.name === 'Duration')?.value).toBe('**1h 00m**');
  expect(embed.fields.find((field) => field.name === 'Recovery')?.value).toBe('1 interruption · 1 resumed from checkpoint');
  expect(text).not.toContain('shift.recovered');
});

test('counts PRs outside the authorization scope as not selected, never as unresolved repairs', () => {
  const { clock, storage } = fixture();
  const state = storage.create(config, clock.now());
  const pr = (number: number, status: Job['status']) => ({ ...job, id: number, number, status });
  const result = (failed: number) => [{ script: 'test', total: 10, failed, pending: 0, status: failed ? 'failed' : 'passed' }];
  const brief = {
    shiftId: state.id, startedAt: new Date(clock.now()).toISOString(), endedAt: new Date(clock.now() + 26_000).toISOString(), reason: 'stop_requested',
    timing: { executionMs: 20_000, idleMs: 6_000, downtimeMs: 0 },
    modelRequests: { observed: 3, budgetCharged: 3, attemptsWithoutCount: 0, ceiling: 3 }, recovery: [],
    repositories: [{ repository: 'example/one', discovered: [pr(1, 'repaired'), pr(2, 'failed'), pr(3, 'queued'), pr(4, 'queued'), pr(5, 'healthy')],
      processed: [{ job: pr(1, 'repaired'), baseline: result(4), validation: result(0), diff: '../../run/repair.diff', findings: [] },
        { job: pr(2, 'failed'), baseline: result(3), validation: [], diff: null, findings: [] },
        { job: pr(5, 'healthy'), baseline: result(0), validation: [], diff: null, findings: [] }] }],
    unresolved: [{ job: pr(2, 'failed'), outcome: 'shift_stop_requested' }, { job: pr(3, 'queued'), outcome: 'pr_not_authorized' },
      { job: pr(4, 'queued'), outcome: 'untrusted_pr_head' }],
  } as unknown as Parameters<typeof briefSummary>[0];
  const summary = briefSummary(brief, state, false);
  expect(summary.totals).toEqual({ discovered: 5, processed: 3, healthy: 1, verifiedRepairs: 1, unresolved: 1, skipped: 2, failuresEliminated: 4 });
  expect(summary.repositories).toEqual([expect.objectContaining({ label: 'repository-1', unresolved: 1, skipped: 2 })]);
  expect(summary.unresolved).toEqual([{ label: 'repository-1', pr: 2, outcome: 'shift_stop_requested' }]);
  const embed = discordPayload(summary).embeds[0]!;
  expect(embed.fields.find((field) => field.name === 'Not selected')?.value).toBe('**2**');
  expect(embed.fields.find((field) => field.name === 'Needs attention')?.value).toBe('**repository-1** #2 · shift stopped before it finished');
  expect(embed.fields.find((field) => field.name === 'Duration')?.value).toBe('**26s**');
});
