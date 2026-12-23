import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createApi } from '../src/api.ts';
import type { ReportView } from '../src/api-contract.ts';
import type { BriefNotifier } from '../src/notify-contract.ts';
import type { Job } from '../src/queue-contract.ts';
import { reportCli } from '../src/report-cli.ts';
import { buildReportModel, clean } from '../src/report-model.ts';
import { renderEngineeringPdf, renderExecutivePdf } from '../src/report-pdf.ts';
import { REPORT_FILES, REPORT_STATUS_FILE, defaultRenderer, readReportStatus, writeReports } from '../src/reports.ts';
import { createShift } from '../src/shift.ts';
import type { ShiftQueue, ShiftReports } from '../src/shift.ts';
import { shiftStorage } from '../src/shift-state.ts';

const token = 'local-api-test-token-with-over-32-characters';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const sha = (char: string) => char.repeat(40);
const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
let runCounter = 0;
const runIdFor = () => `run-${String(++runCounter).padStart(8, '0')}-1111-4111-8111-111111111111`;

interface Pr { repository?: string; number: number; title?: string; result: 'repaired' | 'healthy' | 'failed' | 'skip'; failing?: number; outcome?: string; noEvidence?: boolean }

/** Writes the run artifacts a real repair leaves behind: report, diff, handoffs, attempt events and checkpoints. */
function writeRun(root: string, runId: string, pr: Pr) {
  if (pr.noEvidence) return;
  const dir = join(root, '.tywin', runId);
  mkdirSync(dir, { recursive: true });
  const failing = pr.failing ?? (pr.result === 'healthy' ? 0 : 3);
  const failures = Array.from({ length: Math.min(failing, 10) }, (_, index) => `suite test ${index + 1}\nError: expected 200, got 404\n    at /Users/someone/private/file.ts:1:1`);
  const baseline = [{ script: 'test', total: 20, failed: failing, pending: 0, status: failing ? 'failed' : 'passed', inventory: 'f'.repeat(64), failures }];
  const validation = pr.result === 'repaired' ? [{ script: 'test', total: 20, failed: 0, pending: 0, status: 'passed', inventory: 'f'.repeat(64) }]
    : pr.result === 'failed' ? [{ script: 'test', total: 20, failed: 1, pending: 0, status: 'failed', inventory: 'f'.repeat(64), failures: ['still broken\nError: nope'] }] : [];
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ diff: pr.result === 'repaired' ? 'repair.diff' : null, baseline, validation }));
  if (pr.result === 'repaired') writeFileSync(join(dir, 'repair.diff'), `diff --git a/src/a.ts b/src/a.ts\nindex 1..2 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n const a = 1;\n-export const b = a + 2;\n+export const b = a + 1;\n const c = 3;\n`);
  if (pr.result !== 'healthy') {
    writeFileSync(join(dir, 'handoff-investigator.json'), JSON.stringify({ role: 'investigator', attempt: 1, runId, output: { rootCause: 'Off by one in src/a.ts.', evidence: ['src/a.ts adds 2'], repairGuidance: 'Use 1.' } }));
    writeFileSync(join(dir, 'handoff-repair_engineer.json'), JSON.stringify({ role: 'repair_engineer', attempt: 1, runId, output: [{ path: 'src/a.ts' }] }));
    writeFileSync(join(dir, 'handoff-reviewer.json'), JSON.stringify({ role: 'reviewer', attempt: 1, runId, output: { verdict: pr.result === 'repaired' ? 'approve' : 'reject', findings: ['Non-blocking: rename b.'] } }));
    const events = ['investigator', 'repair_engineer', 'reviewer'].flatMap((role, index) => [
      { timestamp: `2026-12-20T08:00:${String(10 + index * 10).padStart(2, '0')}.000Z`, kind: 'agent.attempt.started', role, attempt: 1 },
      { timestamp: `2026-12-20T08:00:${String(15 + index * 10).padStart(2, '0')}.000Z`, kind: 'agent.attempt.finished', role, attempt: 1, status: 'succeeded' }]);
    writeFileSync(join(dir, 'events.jsonl'), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  }
  writeFileSync(join(dir, 'checkpoints.jsonl'), `${JSON.stringify({ runId, checkpoint: { phase: 'finished', createdAt: '2026-12-20T08:00:50.000Z' } })}\n`);
}

/** Runs a real shift through createShift with a scripted queue, so brief.json, state.json and events.jsonl are genuine. */
async function shift(prs: Pr[], options: { authorize?: 'all' | 'none' | 'listed'; reports?: ShiftReports; notifier?: BriefNotifier; maxJobs?: number } = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-report-'));
  roots.push(root);
  let time = Date.parse('2026-12-20T08:00:00.000Z');
  const clock = { now: () => time, sleep: async (ms: number) => { time += ms; } };
  const names = [...new Set(prs.map((pr) => pr.repository ?? 'example/one'))];
  if (!names.length) names.push('example/one');
  const jobs: Job[] = prs.map((pr, index) => ({ id: index + 1, repository: pr.repository ?? 'example/one', repositoryId: names.indexOf(pr.repository ?? 'example/one') + 1,
    number: pr.number, title: pr.title ?? `Fixture PR ${pr.number}`, baseSha: sha('a'), headSha: sha(String((index % 9) + 1)), headRepositoryId: names.indexOf(pr.repository ?? 'example/one') + 1,
    status: 'queued', current: true, runId: null, outcome: null, updatedAt: new Date(0).toISOString() }));
  const repositories = names.map((name, index) => ({ id: index + 1, name, enabled: true, policy: { repository: '.', editable: ['src/'], tests: ['test'], install: false, loopback: false } }));
  const queue: ShiftQueue = {
    status: async () => ({ jobs, repositories }),
    discover: async () => names.map((repository) => ({ repository, open: jobs.filter((job) => job.repository === repository).length })),
    work: async (id, _sha, controls) => {
      const index = jobs.findIndex((job) => job.id === id);
      const pr = prs[index]!;
      await clock.sleep(1000);
      const runId = runIdFor();
      writeRun(root, runId, pr);
      if (pr.result !== 'healthy') controls?.reserve(3).observed(3);
      const status = pr.result === 'repaired' ? 'repaired' : pr.result === 'healthy' ? 'healthy' : 'failed';
      const outcome = pr.outcome ?? (pr.result === 'repaired' ? 'repair_validated' : pr.result === 'healthy' ? 'already_passing' : 'validation_failed');
      return jobs[index] = { ...jobs[index]!, runId, status, outcome } as Job;
    },
  };
  const authorize = options.authorize ?? 'listed';
  const config = { repositories: names, durationSeconds: 60, discoverySeconds: 30, jobTimeoutSeconds: 60, maxJobs: options.maxJobs ?? Math.max(1, prs.length),
    maxRetries: 0, maxModelRequests: 3 * Math.max(1, prs.length),
    ...(authorize === 'all' ? {} : { authorizedPullRequests: authorize === 'none' ? [] : jobs.filter((_job, index) => prs[index]!.result !== 'skip')
      .map((job) => ({ repository: job.repository, number: job.number, baseSha: job.baseSha, headSha: job.headSha })) }) };
  const created = createShift(root, queue, clock, options.notifier ? [options.notifier] : [], options.reports ?? (async () => undefined));
  const brief = await created.start(config);
  return { root, shiftId: brief.shiftId, dir: shiftStorage(root).path(brief.shiftId), created, queue, clock };
}

function notifier() {
  const send = vi.fn<BriefNotifier['send']>(async () => ({ kind: 'delivered', httpStatus: 200, messageId: '1' }));
  return { send, notifier: { channel: 'discord', destination: 'Discord webhook ••••0000', includeRepositories: false, send } as BriefNotifier };
}

test('a normal shift gets a one-page executive brief and a full engineering report, without touching evidence', async () => {
  const { root, shiftId, dir } = await shift([{ number: 1, result: 'repaired', failing: 14 }, { number: 2, result: 'repaired', failing: 3 }, { number: 3, result: 'healthy' }]);
  const before = ['brief.json', 'brief.md', 'state.json', 'events.jsonl', 'notifications.json'].map((name) => hash(join(dir, name)));
  const status = await writeReports(root, shiftId, { now: () => new Date('2026-12-20T09:00:00Z') });
  expect(status).toMatchObject({ state: 'ready', shiftId, files: { executive: { pages: 1, name: REPORT_FILES.executive }, engineering: { name: REPORT_FILES.engineering } } });
  expect(status.files.engineering!.pages).toBeGreaterThanOrEqual(5);
  expect(readFileSync(join(dir, REPORT_FILES.executive)).subarray(0, 5).toString()).toBe('%PDF-');
  expect(readReportStatus(dir)).toEqual(status);
  expect(['brief.json', 'brief.md', 'state.json', 'events.jsonl', 'notifications.json'].map((name) => hash(join(dir, name)))).toEqual(before);

  const model = buildReportModel(root, shiftId);
  expect(model.totals).toMatchObject({ processed: 3, repaired: 2, healthy: 1, unresolved: 0, failuresEliminated: 17, notSelected: 0 });
  expect(model.summary).toBe('Tywin verified 2 repairs across 1 repository, eliminating 17 failing tests. 1 pull request already passed and needed no change. Nothing needs your attention.');
  const repaired = model.prs.find((pr) => pr.number === 1)!;
  expect(repaired).toMatchObject({ result: 'repaired', failingBeforeTotal: 14, failingAfterTotal: 0, modelRequests: { reserved: 3, observed: 3 },
    investigator: { rootCause: 'Off by one in src/a.ts.' }, reviewer: { verdict: 'approve' }, diffStats: { files: ['src/a.ts'], additions: 1, deletions: 1 },
    tests: { inventoryUnchanged: true }, checkpoints: { count: 1, lastPhase: 'finished' } });
  expect(repaired.failingBefore).toHaveLength(10);
  expect(repaired.failingBefore[0]).toEqual({ name: 'suite test 1', error: 'Error: expected 200, got 404' });
  expect(repaired.specialists.map((item) => [item.role, item.durationMs])).toEqual([['investigator', 5000], ['repair_engineer', 5000], ['reviewer', 5000]]);
  expect(model.limitations.join(' ')).toMatch(/nothing was published or merged.*no candidate SonarQube verification/);
});

test('rendering is deterministic for the same evidence', async () => {
  const { root, shiftId } = await shift([{ number: 1, result: 'repaired' }]);
  const model = buildReportModel(root, shiftId);
  expect((await renderExecutivePdf(model)).equals(await renderExecutivePdf(buildReportModel(root, shiftId)))).toBe(true);
  expect((await renderEngineeringPdf(model)).equals(await renderEngineeringPdf(model))).toBe(true);
});

test('healthy-only and monitoring-only shifts say so and still fit one page', async () => {
  const healthy = await shift([{ number: 4, result: 'healthy' }, { number: 5, result: 'healthy' }]);
  const model = buildReportModel(healthy.root, healthy.shiftId);
  expect(model.summary).toBe('Tywin checked 2 pull requests across 1 repository; all already passed, so no repair was needed. Nothing needs your attention.');
  expect(model.prs.every((pr) => pr.specialists.length === 0 && pr.modelRequests.reserved === 0)).toBe(true);
  expect(pages(await renderExecutivePdf(model))).toBe(1);

  const monitoring = await shift([{ number: 6, result: 'skip' }, { number: 7, result: 'skip' }], { authorize: 'none' });
  const watched = buildReportModel(monitoring.root, monitoring.shiftId);
  expect(watched.shift.authorization).toBe('monitoring');
  expect(watched.totals).toMatchObject({ processed: 0, notSelected: 2, unresolved: 0 });
  expect(watched.summary).toMatch(/^Monitoring only: Tywin watched 2 pull requests across 1 repository and was not asked to repair any\./);
  expect(watched.nextActions).toContain('Authorize the pull requests you want repaired in the next shift.');
  expect((await writeReports(monitoring.root, monitoring.shiftId)).state).toBe('ready');
});

test('failed and excluded pull requests are never presented as repairs', async () => {
  const { root, shiftId } = await shift([{ number: 8, result: 'repaired' }, { number: 9, result: 'failed' }, { number: 10, result: 'skip' }]);
  const model = buildReportModel(root, shiftId);
  expect(model.totals).toMatchObject({ processed: 2, repaired: 1, unresolved: 1, notSelected: 1, failuresEliminated: 3 });
  const failed = model.prs.find((pr) => pr.number === 9)!;
  expect(failed).toMatchObject({ result: 'unresolved', reason: 'Patch did not pass the original tests', failuresEliminated: 0, diff: null });
  expect(failed.risks[0]).toMatch(/^Unresolved: .*No verified patch exists/);
  expect(model.notSelected).toEqual([expect.objectContaining({ number: 10, reason: 'Not selected for this shift' })]);
  expect(model.summary).toMatch(/1 pull request needs your attention\. 1 pull request was not selected for repair\./);
  expect((await writeReports(root, shiftId)).state).toBe('ready');
});

test('budget exhaustion and manual stops read as unresolved with plain reasons', async () => {
  const { root, shiftId } = await shift([{ number: 11, result: 'failed', outcome: 'shift_model_budget_exhausted' }, { number: 12, result: 'failed', outcome: 'shift_stop_requested' }]);
  const model = buildReportModel(root, shiftId);
  expect(model.prs.map((pr) => [pr.result, pr.reason])).toEqual([['unresolved', 'Model budget exhausted'], ['unresolved', 'Shift stopped before this PR finished']]);
  expect(model.prs[1]!.actions).toContain('Authorize this PR again in a future shift.');
  expect(model.summary).toMatch(/verified no repair\. 2 pull requests need your attention\./);
});

test('multi-repository shifts report per-repository outcomes', async () => {
  const { root, shiftId } = await shift([{ repository: 'acme/api', number: 1, result: 'repaired' }, { repository: 'acme/web', number: 2, result: 'healthy' },
    { repository: 'acme/web', number: 3, result: 'failed' }]);
  const model = buildReportModel(root, shiftId);
  expect(model.repositories).toEqual([
    { name: 'acme/api', discovered: 1, processed: 1, repaired: 1, healthy: 0, unresolved: 0, notSelected: 0 },
    { name: 'acme/web', discovered: 2, processed: 2, repaired: 0, healthy: 1, unresolved: 1, notSelected: 0 }]);
  expect(model.summary).toMatch(/^Tywin verified 1 repair across 2 repositories/);
  expect((await writeReports(root, shiftId)).files.executive?.pages).toBe(1);
});

test('large shifts keep the executive brief on one page and list every PR in the engineering report', async () => {
  const prs: Pr[] = Array.from({ length: 40 }, (_, index) => ({ repository: `acme/repo-${index % 6}`, number: index + 1, result: index % 3 ? 'repaired' : index % 2 ? 'failed' : 'healthy', failing: 12 }));
  const { root, shiftId } = await shift(prs, { maxJobs: 40 });
  const model = buildReportModel(root, shiftId);
  expect(model.prs).toHaveLength(40);
  const executive = await renderExecutivePdf(model);
  expect(pages(executive)).toBe(1);
  expect(pages(await renderEngineeringPdf(model))).toBeGreaterThan(40);
});

test('recovered shifts report interruptions and resumes', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-report-'));
  roots.push(root);
  let time = Date.parse('2026-12-20T08:00:00.000Z');
  const clock = { now: () => time, sleep: async (ms: number) => { time += ms; } };
  const runId = runIdFor();
  const job: Job = { id: 1, repository: 'example/one', repositoryId: 1, number: 21, title: 'Recovered PR', baseSha: sha('a'), headSha: sha('b'), headRepositoryId: 1,
    status: 'interrupted', current: true, runId, outcome: null, updatedAt: new Date(0).toISOString() };
  const jobs = [job];
  writeRun(root, runId, { number: 21, result: 'repaired', failing: 14 });
  const storage = shiftStorage(root);
  const config = { repositories: ['example/one'], durationSeconds: 60, discoverySeconds: 30, jobTimeoutSeconds: 60, maxJobs: 1, maxRetries: 1, maxModelRequests: 6 };
  const state = storage.create(config, clock.now());
  state.jobs = [{ job, attempts: 1, settled: false }];
  storage.save(state);
  storage.event(state, clock.now(), 'job.interrupted', job);
  time += 30_000;
  const queue: ShiftQueue = { status: async () => ({ jobs, repositories: [{ id: 1, name: 'example/one', enabled: true, policy: { repository: '.', editable: ['src/'], tests: ['test'], install: false, loopback: false } }] }),
    discover: async () => [{ repository: 'example/one', open: 1 }],
    work: async () => (jobs[0] = { ...job, status: 'repaired', outcome: 'repair_validated' }) };
  await createShift(root, queue, clock, [], async () => undefined).resume(state.id);
  const model = buildReportModel(root, state.id);
  expect(model.recovery.interruptions).toBeGreaterThanOrEqual(1);
  expect(model.recovery.resumes).toBeGreaterThanOrEqual(1);
  expect(model.summary).toMatch(/recovered from 1 interruption using saved checkpoints/);
  expect(model.timeline.map((item) => item.text)).toContain('Shift resumed after downtime');
  expect((await writeReports(root, state.id)).state).toBe('ready');
});

test('missing optional evidence is reported as missing, and a missing brief fails cleanly', async () => {
  const { root, shiftId, dir } = await shift([{ number: 1, result: 'repaired', noEvidence: true }]);
  const model = buildReportModel(root, shiftId);
  expect(model.prs[0]).toMatchObject({ evidence: [], specialists: [], investigator: null, diff: null, checkpoints: { count: 0 } });
  expect((await writeReports(root, shiftId)).state).toBe('ready');

  rmSync(join(dir, 'brief.json'));
  const status = await writeReports(root, shiftId);
  expect(status).toMatchObject({ state: 'failed', error: 'report_evidence_missing' });
  // The earlier good PDFs stay downloadable after a failed regeneration.
  expect(status.files.executive?.pages).toBe(1);
  expect(existsSync(join(dir, REPORT_FILES.executive))).toBe(true);
});

test('untrusted text loses control characters and machine paths', () => {
  expect(clean('fix\u0007 \u202ehidden /Users/alice/secret/token.txt and /tmp/x/y')).toBe('fix hidden <path> and <path>');
  expect(clean('Error: \u001b[2mexpect(\u001b[22m\u001b[31melement\u001b[39m)')).toBe('Error: expect(element)');
});

test('historical reports can be written elsewhere without touching the shift directory', async () => {
  const { root, shiftId, dir } = await shift([{ number: 1, result: 'repaired' }]);
  const out = join(root, 'package');
  const status = await writeReports(root, shiftId, { outDir: out, evidenceBaseUrl: 'https://github.com/acme/tywin/blob/main/runs/x' });
  expect(status.state).toBe('ready');
  expect(existsSync(join(out, REPORT_FILES.engineering))).toBe(true);
  expect(existsSync(join(dir, REPORT_STATUS_FILE))).toBe(false);
  expect(readFileSync(join(out, REPORT_FILES.engineering)).toString('latin1')).toContain('/URI (https://github.com/acme/tywin/blob/main/runs/x/');
});

test('a report failure changes neither the shift outcome, the brief nor the notification', async () => {
  const { send, notifier: channel } = notifier();
  const reports = vi.fn<ShiftReports>(async () => { throw new Error('renderer exploded'); });
  const { dir, shiftId, root } = await shift([{ number: 1, result: 'repaired' }], { reports, notifier: channel });
  expect(reports).toHaveBeenCalledWith(root, shiftId);
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(join(dir, 'brief.json'), 'utf8'))).toMatchObject({ shiftId, reason: 'duration_elapsed' });
  expect(JSON.parse(readFileSync(join(dir, 'notifications.json'), 'utf8')).deliveries.discord.status).toBe('delivered');

  const failing = { ...defaultRenderer, executive: async () => { throw new Error('/Users/alice/secret boom'); } };
  const status = await writeReports(root, shiftId, { renderer: failing });
  expect(status).toMatchObject({ state: 'failed', error: 'report_render_failed', files: {} });
  expect(JSON.stringify(readReportStatus(dir))).not.toContain('alice');
});

test('a successful shift writes its reports automatically after delivery', async () => {
  const order: string[] = [];
  const { send, notifier: channel } = notifier();
  send.mockImplementation(async () => { order.push('deliver'); return { kind: 'delivered', httpStatus: 200, messageId: '1' }; });
  const { dir } = await shift([{ number: 1, result: 'repaired' }], { notifier: channel,
    reports: async (root, id) => { order.push('reports'); return writeReports(root, id); } });
  expect(order).toEqual(['deliver', 'reports']);
  expect(readReportStatus(dir)?.state).toBe('ready');
});

function api(root: string, reports?: (root: string, id: string) => Promise<never>) {
  const queue = { register: vi.fn(), setEnabled: vi.fn(), status: async () => ({ repositories: [], jobs: [] }) };
  const shiftApi = { start: vi.fn(), resume: vi.fn(), stop: vi.fn() };
  const app = createApi({ root, token, policies: new Map(), queue: queue as never, shift: shiftApi as never, ...(reports ? { reports } : {}) });
  const send = (path: string, init: RequestInit = {}, auth = true) => {
    const headers = new Headers(init.headers);
    if (auth) headers.set('Authorization', `Bearer ${token}`);
    return app.request(path, { ...init, headers });
  };
  return send;
}

test('the API serves report status, authenticated downloads and regeneration without resending notifications', async () => {
  const { send: deliver, notifier: channel } = notifier();
  const { root, shiftId, dir } = await shift([{ number: 1, result: 'repaired' }], { notifier: channel });
  const send = api(root);
  const briefBefore = hash(join(dir, 'brief.json'));

  expect(await (await send(`/api/shifts/${shiftId}/reports`)).json()).toMatchObject({ state: 'missing', ended: true, briefAvailable: true, files: {} });
  expect((await send(`/api/shifts/${shiftId}/reports/executive`)).status).toBe(404);

  const generated = await send(`/api/shifts/${shiftId}/reports`, { method: 'POST' });
  expect(generated.status).toBe(200);
  const view = await generated.json() as ReportView;
  expect(view).toMatchObject({ state: 'ready', files: { executive: { pages: 1 } }, generating: false });

  const pdf = await send(`/api/shifts/${shiftId}/reports/executive`);
  expect(pdf.status).toBe(200);
  expect(pdf.headers.get('content-type')).toBe('application/pdf');
  expect(pdf.headers.get('content-disposition')).toBe(`attachment; filename="tywin-morning-brief-${shiftId.slice(6, 14)}.pdf"`);
  expect(pdf.headers.get('cache-control')).toBe('no-store');
  expect(Buffer.from(await pdf.arrayBuffer()).equals(readFileSync(join(dir, REPORT_FILES.executive)))).toBe(true);
  expect((await send(`/api/shifts/${shiftId}/reports/engineering?inline=1`)).headers.get('content-disposition')).toMatch(/^inline; /);

  expect(deliver).toHaveBeenCalledTimes(1);
  expect(hash(join(dir, 'brief.json'))).toBe(briefBefore);

  // A changed brief marks the PDFs stale until they are regenerated.
  writeFileSync(join(dir, 'brief.json'), readFileSync(join(dir, 'brief.json'), 'utf8').replace('"schemaVersion"', '"schemaVersion" '));
  expect(await (await send(`/api/shifts/${shiftId}/reports`)).json()).toMatchObject({ state: 'stale' });
});

test('the API refuses unauthenticated, malformed, unfinished and linked report requests', async () => {
  const { root, shiftId, dir } = await shift([{ number: 1, result: 'repaired' }]);
  await writeReports(root, shiftId);
  const send = api(root);
  const unauthorized = await send(`/api/shifts/${shiftId}/reports/executive`, {}, false);
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get('content-type')).toMatch(/json/);
  expect((await send(`/api/shifts/${shiftId}/reports`, { method: 'POST' }, false)).status).toBe(401);
  expect((await send(`/api/shifts/${shiftId}/reports/brief.json`)).status).toBe(400);
  expect((await send(`/api/shifts/${shiftId}/reports/..%2Fstate.json`)).status).toBe(400);
  expect((await send(`/api/shifts/..%2F..%2Fetc/reports/executive`)).status).toBe(400);
  expect((await send(`/api/shifts/${shiftId}/reports`, { method: 'POST', headers: { Origin: 'http://evil.example' } })).status).toBe(403);

  // A report file replaced by a symlink is never followed.
  rmSync(join(dir, REPORT_FILES.engineering));
  symlinkSync(join(dir, 'brief.json'), join(dir, REPORT_FILES.engineering));
  expect((await send(`/api/shifts/${shiftId}/reports/engineering`)).status).toBe(404);

  // Unfinished shifts cannot be rendered yet.
  const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  delete state.endedAt;
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  expect(await (await send(`/api/shifts/${shiftId}/reports`, { method: 'POST' })).json()).toEqual({ error: 'shift_not_ended' });
});

test('the report CLI regenerates historical shifts into a separate folder and reports clear errors', async () => {
  const { root, shiftId, dir } = await shift([{ number: 1, result: 'repaired' }]);
  const lines: string[] = [];
  const io = { log: (line: string) => lines.push(line), error: (line: string) => lines.push(line) };
  const env = { TYWIN_STATE_ROOT: root };
  const run = (args: string[]) => reportCli(args, io, env, root);
  for (const name of ['out', 'package']) mkdirSync(join(root, 'runs', name), { recursive: true });
  expect(await run([shiftId, '--package', 'out', '--evidence-base-url', 'https://github.com/acme/x/blob/main/runs/y'])).toBe(0);
  expect(lines.join('\n')).toMatch(/morning-brief\.pdf {2}1 page .*\n.*engineering-report\.pdf .*\nTywin report: ready/);
  expect(existsSync(join(root, 'runs', 'out', REPORT_FILES.executive))).toBe(true);
  expect(existsSync(join(dir, REPORT_STATUS_FILE))).toBe(false);
  expect(await run([shiftId, '--package', 'package', '--evidence-layout', 'export', '--summary', '--evidence-base-url', 'https://example.org/p'])).toBe(0);
  const summary = JSON.parse(readFileSync(join(root, 'runs', 'package', 'summary.json'), 'utf8'));
  expect(summary).toMatchObject({ generatedFrom: { shiftId }, totals: { repaired: 1 }, pullRequests: [{ number: 1, result: 'repaired' }] });
  const pdf = readFileSync(join(root, 'runs', 'package', REPORT_FILES.engineering)).toString('latin1');
  expect(pdf).toMatch(/\/URI \(https:\/\/example\.org\/p\/run-[0-9a-f-]+\/result\.json\)/);
  expect(pdf).not.toContain('checkpoints.jsonl)');
  expect(await run([shiftId, '--package', 'package', '--evidence-layout', 'other'])).toBe(1);
  // Without TYWIN_STATE_ROOT the current folder is the state root, as for Tywin's other CLIs.
  expect(await reportCli([shiftId], io, {}, root)).toBe(0);
  expect(readReportStatus(dir)?.state).toBe('ready');

  lines.length = 0;
  expect(await run([])).toBe(2);
  expect(await run([shiftId, '--bogus'])).toBe(2);
  expect(await run([shiftId, '--state', root])).toBe(2);
  lines.length = 0;
  expect(await run([shiftId, '--evidence-base-url', 'http://insecure.example'])).toBe(1);
  expect(await run(['shift-00000000-0000-0000-0000-000000000000'])).toBe(1);
  expect(await run(['../escape'])).toBe(1);
  for (const name of ['..', '../elsewhere', '/tmp/x', '.', 'missing', 'out/..', '']) expect(await run([shiftId, '--package', name])).toBe(1);
  expect(await reportCli([shiftId, '--package', 'out'], io, env, join(root, 'runs'))).toBe(1);
  expect(await run([shiftId, '--summary'])).toBe(1);
  expect(lines).toEqual(['Tywin report: invalid_evidence_base_url', 'Tywin report: shift_not_found', 'Tywin report: invalid_shift_id',
    ...Array<string>(8).fill('Tywin report: package_not_found'), 'Tywin report: summary_requires_package']);
  lines.length = 0;
  rmSync(join(dir, 'brief.json'));
  expect(await run([shiftId])).toBe(1);
  expect(lines).toEqual([expect.stringMatching(/^morning-brief/), expect.stringMatching(/^engineering-report/), 'Tywin report: report_evidence_missing']);
  const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  delete state.endedAt;
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  expect(await run([shiftId])).toBe(1);
  expect(lines.at(-1)).toBe('Tywin report: shift_not_ended');
});
