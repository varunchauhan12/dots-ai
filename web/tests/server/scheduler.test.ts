/**
 * End-to-end control of the real scheduler from the console client:
 * console client → proxy → real createApi → real createShift + createQueue → injected repair worker.
 *
 * Only GitHub and the repair worker are injected (no network, no Tirion, no model calls). Everything else is
 * production code: queue SQLite, scheduler lock, shift state, events, SSE, brief and the console proxy.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../../src/api.ts';
import type { PullRequest } from '../../../src/queue-contract.ts';
import { createQueue } from '../../../src/queue.ts';
import type { repairRepository } from '../../../src/external.ts';
import { createShift } from '../../../src/shift.ts';
import type { WorkflowControls } from '../../../src/shift-contract.ts';
import { api, streamPaths } from '../../src/api/client.ts';
import { EventStream } from '../../src/api/sse.ts';
import { close, startProxy, TOKEN } from './helpers.ts';

const REPO = 'acme/stockroom';
const ID = 7;
const realFetch = globalThis.fetch;
let root: string;
let checkout: string;
let base: string;
let heads: string[];
let pulls: PullRequest[];
let server: ReturnType<typeof serve>;
let proxy: Awaited<ReturnType<typeof startProxy>>;
let queue: ReturnType<typeof createQueue>;
let browser: typeof fetch;
/** Controls each injected repair run: tests release it to let the scheduler continue. */
let gate: { release: () => void; started: Promise<void>; markStarted: () => void };
const repairs: number[] = [];

function newGate() {
  let release!: () => void;
  let markStarted!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  return { release, started, markStarted, released };
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).toString().trim();

function browserFetch(origin: string): typeof fetch {
  return ((input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Origin', origin);
    return realFetch(`${origin}${input}`, { ...init, headers });
  }) as typeof fetch;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(value).slice(0, 400)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

beforeAll(async () => {
  const tmp = realpathSync(tmpdir());
  root = mkdtempSync(join(tmp, 'tywin-scheduler-root-'));
  checkout = mkdtempSync(join(tmp, 'tywin-scheduler-checkout-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  writeFileSync(join(checkout, 'package.json'), '{}\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
  heads = ['one', 'two'].map((name) => {
    writeFileSync(join(checkout, `${name}.txt`), `${name}\n`);
    git('add', '.');
    git('commit', '-q', '-m', name);
    return git('rev-parse', 'HEAD');
  });
  pulls = heads.map((headSha, index) => ({ repositoryId: ID, number: index + 1, title: `PR ${index + 1}`, baseSha: base, headSha, headRepositoryId: ID }));
  const policy = join(root, 'stockroom.policy.json');
  writeFileSync(policy, JSON.stringify({ repository: checkout, revision: 'main', editable: ['src/'], tests: ['test'], install: false, loopback: false,
    model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 } }));

  const github = { repository: async (name: string) => ({ id: ID, name }), openPulls: async () => pulls.map((pull) => ({ ...pull })) };
  // Injected worker: behaves like the external workflow's budget and specialist contract, without Tirion.
  const repair = (async (_root: string, input: { runId: string; queued: { job: { prNumber: number } }; controls?: WorkflowControls }) => {
    const { controls } = input;
    repairs.push(input.queued.job.prNumber);
    const reservation = controls!.reserve(1);
    controls!.event('agent.attempt.started', { schemaVersion: 1, role: 'investigator', attempt: 1, runId: input.runId });
    gate.markStarted();
    await Promise.race([(gate as unknown as { released: Promise<void> }).released,
      new Promise((_resolve, reject) => controls!.signal.addEventListener('abort', () => reject(new Error('shift_job_timeout')), { once: true }))]);
    reservation.observed(1);
    controls!.event('agent.attempt.finished', { schemaVersion: 1, role: 'investigator', attempt: 1, status: 'succeeded', runId: input.runId });
    return { outcome: 'repair_validated', status: 'succeeded', runId: input.runId };
  }) as unknown as typeof repairRepository;

  queue = createQueue(root, github, repair);
  const shift = createShift(root, queue, undefined, []);
  const app = createApi({ root, token: TOKEN, policies: new Map([['stockroom', policy]]), queue, shift, pollMs: 5 });
  server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const instance = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(instance));
  });
  proxy = await startProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  browser = browserFetch(proxy.origin);
  vi.stubGlobal('fetch', browser);
});

afterAll(async () => {
  gate?.release();
  vi.unstubAllGlobals();
  if (proxy) await close(proxy.server);
  if (server) {
    (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  queue?.close();
  for (const dir of [root, checkout]) if (dir) rmSync(dir, { recursive: true, force: true });
});

const config = (overrides: object = {}) => ({ repositories: [REPO], durationSeconds: 4, discoverySeconds: 1, jobTimeoutSeconds: 30,
  maxJobs: 2, maxRetries: 0, maxModelRequests: 3, ...overrides });

describe('console → real scheduler', () => {
  it('registers, pauses, enables and discovers a repository through the console API', async () => {
    const registered = await api.registerRepository(REPO, 'stockroom');
    expect(registered).toMatchObject({ id: ID, name: REPO, enabled: true });
    expect(registered.policy.model).toEqual({ attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 });
    await expect(api.registerRepository(REPO, 'stockroom')).rejects.toMatchObject({ status: 409, code: 'repository_already_registered' });

    expect((await api.setRepositoryEnabled(ID, false)).enabled).toBe(false);
    await expect(api.discoverRepository(ID)).rejects.toMatchObject({ status: 409, code: 'repository_paused' });
    expect((await api.setRepositoryEnabled(ID, true)).enabled).toBe(true);

    const discovered = await api.discoverRepository(ID);
    expect(discovered.open).toBe(2);
    expect(discovered.jobs.map((job) => [job.number, job.status, job.headSha])).toEqual([[1, 'queued', heads[0]], [2, 'queued', heads[1]]]);
    await expect(api.discoverRepository(999)).rejects.toMatchObject({ status: 404, code: 'repository_not_found' });
  });

  it('starts a pinned shift that runs only the authorized revision, survives a closed stream and publishes a brief', async () => {
    gate = newGate();
    const view = await api.startShift(config({ durationSeconds: 8, authorizedPullRequests: [{ repository: REPO, number: 1, baseSha: base, headSha: heads[0]! }] }));
    expect(view).toMatchObject({ process: 'running_here', stopRequested: false });
    const id = view.persisted.id;

    // A browser tab subscribes to the live stream and sees the specialist start.
    const stream = new EventStream(streamPaths.shift(id), { fetch: browser, idleCloseMs: 0 });
    const unsubscribe = stream.subscribe(() => {});
    await gate.started;
    await until(async () => stream.getSnapshot().events.map((event) => event.kind), (kinds) => kinds.includes('agent.attempt.started'));
    const kinds = stream.getSnapshot().events.map((event) => event.kind);
    expect(kinds).toEqual(expect.arrayContaining(['shift.started', 'repository.discovered', 'pr.discovered', 'pr.revision_rejected', 'job.started', 'model.reserved']));
    expect(stream.getSnapshot().state).toBe('live');

    // Scheduler locking: a second shift and a discovery both refuse while this one owns the locks.
    await expect(api.startShift(config())).rejects.toMatchObject({ status: 409, code: 'shift_scheduler_busy' });
    await expect(api.discoverRepository(ID)).rejects.toMatchObject({ status: 409, code: 'queue_busy' });
    const live = (await api.shifts()).find((item) => item.persisted.id === id)!;
    expect(live).toMatchObject({ process: 'running_here', budget: { charged: 1, modelRequestLimit: 3, selected: 1 } });

    // The tab closes. The scheduler keeps running in the API process and finishes on its own.
    unsubscribe();
    stream.stop();
    gate.release();
    const ended = await until(() => api.shift(id), (item) => item.persisted.endedAt !== undefined);
    expect(ended.persisted.reason).toBe('duration_elapsed');
    expect(ended.budget).toMatchObject({ charged: 1, observed: 1 });
    expect(repairs).toEqual([1]);

    const jobs = await api.jobs();
    expect(jobs.map((job) => [job.number, job.status, job.outcome])).toEqual([[1, 'repaired', 'repair_validated'], [2, 'queued', null]]);
    const brief = await api.brief(id);
    expect(brief.reason).toBe('duration_elapsed');
    expect(brief.modelRequests).toMatchObject({ observed: 1, budgetCharged: 1, ceiling: 3 });
    expect(brief.unresolved.map(({ job, outcome }) => [job.number, outcome])).toEqual([[2, 'pr_not_authorized']]);
    expect((await api.shiftNotifications(id)).skipped?.reason).toBe('not_configured');

    // Ended shifts cannot be resumed or stopped.
    await expect(api.resumeShift(id)).rejects.toMatchObject({ status: 409, code: 'shift_already_ended' });
    await expect(api.stopShift(id)).rejects.toMatchObject({ status: 409, code: 'shift_already_ended' });
  }, 40_000);

  it('stops a running monitoring-only shift cooperatively', async () => {
    const view = await api.startShift(config({ durationSeconds: 120, authorizedPullRequests: [] }));
    expect(view.process).toBe('running_here');
    const stopped = await api.stopShift(view.persisted.id);
    expect(stopped.stopRequested).toBe(true);
    const ended = await until(() => api.shift(view.persisted.id), (item) => item.persisted.endedAt !== undefined);
    expect(ended.persisted.reason).toBe('stop_requested');
    expect(ended.persisted.jobs).toEqual([]);
    expect(repairs).toEqual([1]);
    // The lock is released: a new shift could start again (not started here).
    expect((await api.shifts()).every((item) => item.persisted.endedAt !== undefined)).toBe(true);
  }, 30_000);
});
