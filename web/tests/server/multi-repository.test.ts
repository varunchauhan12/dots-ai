/**
 * Multi-repository operation through the console client and proxy, against the real createApi,
 * createQueue and createShift. Only GitHub and the repair worker are injected; no network, Tirion or model.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../../src/api.ts';
import type { repairRepository } from '../../../src/external.ts';
import type { PullRequest } from '../../../src/queue-contract.ts';
import { createQueue } from '../../../src/queue.ts';
import { createShift } from '../../../src/shift.ts';
import type { WorkflowControls } from '../../../src/shift-contract.ts';
import { api } from '../../src/api/client.ts';
import { close, startProxy, TOKEN } from './helpers.ts';

const realFetch = globalThis.fetch;
const dirs: string[] = [];
const repos = { stock: { name: 'acme/stockroom', id: 7 }, ledger: { name: 'acme/ledger', id: 8 } } as const;
type Key = keyof typeof repos;
const checkouts = {} as Record<Key, string>;
const bases = {} as Record<Key, string>;
const pulls: Record<number, PullRequest[]> = { 7: [], 8: [] };
const repairs: string[] = [];
let root: string;
let server: ReturnType<typeof serve>;
let proxy: Awaited<ReturnType<typeof startProxy>>;
let queue: ReturnType<typeof createQueue>;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).toString().trim();
const temp = (prefix: string) => { const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix)); dirs.push(dir); return dir; };
function commit(dir: string, file: string) {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', file);
  return git(dir, 'rev-parse', 'HEAD');
}
function checkout(origin: string, lockfile = true) {
  const dir = temp('tywin-multi-checkout-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'remote', 'add', 'origin', origin);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
  if (lockfile) writeFileSync(join(dir, 'package-lock.json'), '{}\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
}
const pr = (key: Key, number: number, headSha: string): PullRequest =>
  ({ repositoryId: repos[key].id, number, title: `${key} PR ${number}`, baseSha: bases[key], headSha, headRepositoryId: repos[key].id });
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(value).slice(0, 300)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const config = (overrides: object) => ({ repositories: [repos.stock.name, repos.ledger.name], durationSeconds: 3, discoverySeconds: 1,
  jobTimeoutSeconds: 30, maxJobs: 6, maxRetries: 0, maxModelRequests: 12, ...overrides });

beforeAll(async () => {
  root = temp('tywin-multi-root-');
  for (const key of ['stock', 'ledger'] as const) {
    checkouts[key] = checkout(`https://github.com/${repos[key].name}.git`);
    bases[key] = git(checkouts[key], 'rev-parse', 'HEAD');
  }
  pulls[7] = [pr('stock', 1, commit(checkouts.stock, 'a.txt')), pr('stock', 2, commit(checkouts.stock, 'b.txt'))];
  pulls[8] = [pr('ledger', 1, commit(checkouts.ledger, 'c.txt')), pr('ledger', 2, commit(checkouts.ledger, 'd.txt'))];
  const unready = checkout('https://github.com/acme/unready.git', false);
  const policy = (name: string, repository: string) => {
    const file = join(root, `${name}.policy.json`);
    writeFileSync(file, JSON.stringify({ repository, revision: 'main', editable: ['src/'], tests: ['test'], install: true, loopback: false,
      model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 } }));
    return file;
  };
  const policies = new Map([['stockroom', policy('stockroom', checkouts.stock)], ['ledger', policy('ledger', checkouts.ledger)],
    ['unready', policy('unready', unready)], ['gone', join(root, 'missing.policy.json')]]);

  const byName = new Map<string, number>(Object.values(repos).map((repo) => [repo.name, repo.id]));
  const github = {
    repository: async (name: string) => ({ id: byName.get(name) ?? 99, name }),
    openPulls: async (_name: string, id: number) => (pulls[id] ?? []).map((item) => ({ ...item })),
  };
  const repair = (async (_root: string, input: { runId: string; queued: { job: { githubRepository: string; prNumber: number; headSha: string } }; controls?: WorkflowControls }) => {
    const { job } = input.queued;
    repairs.push(`${job.githubRepository}#${job.prNumber}@${job.headSha.slice(0, 7)}`);
    input.controls!.reserve(1).observed(1);
    return { outcome: job.prNumber === 2 ? 'already_passing' : 'repair_validated', status: 'succeeded', runId: input.runId };
  }) as unknown as typeof repairRepository;

  queue = createQueue(root, github, repair);
  const app = createApi({ root, token: TOKEN, policies, queue, shift: createShift(root, queue, undefined, []), pollMs: 5 });
  server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const instance = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(instance));
  });
  proxy = await startProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubGlobal('fetch', ((input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Origin', proxy.origin);
    return realFetch(`${proxy.origin}${input}`, { ...init, headers });
  }) as typeof fetch);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (proxy) await close(proxy.server);
  if (server) {
    (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  queue?.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('multi-repository operation', () => {
  it('lists approved policies with readiness and registers both ready repositories', async () => {
    const before = await api.policies();
    expect(before.map((item) => [item.policyId, item.repository, item.ready, item.registered])).toEqual([
      ['gone', null, false, null], ['ledger', 'acme/ledger', true, null], ['stockroom', 'acme/stockroom', true, null], ['unready', 'acme/unready', false, null]]);
    expect(before.find((item) => item.policyId === 'gone')!.checks).toEqual([{ check: 'policy', ok: false, code: 'policy_file_missing' }]);
    expect(before.find((item) => item.policyId === 'unready')!.checks.find((item) => !item.ok)).toEqual({ check: 'lockfile', ok: false, code: 'lockfile_missing' });
    expect(JSON.stringify(before)).not.toContain('.policy.json');

    for (const policyId of ['stockroom', 'ledger']) {
      const ready = before.find((item) => item.policyId === policyId)!;
      const registered = await api.registerRepository(ready.repository!, policyId);
      expect((await api.discoverRepository(registered.id)).jobs).toHaveLength(2);
    }
    const after = await api.policies();
    expect(after.filter((item) => item.registered).map((item) => [item.policyId, item.registered])).toEqual([
      ['ledger', { id: 8, enabled: true }], ['stockroom', { id: 7, enabled: true }]]);
    expect((await api.jobs({ repository: 'acme/ledger' })).map((job) => job.number)).toEqual([1, 2]);
  });

  it('runs pinned PRs from two repositories in one shift and reports them per repository', async () => {
    const pins = [pulls[7]![0]!, pulls[8]![0]!].map((item) => ({ repository: item.repositoryId === 7 ? repos.stock.name : repos.ledger.name,
      number: item.number, baseSha: item.baseSha, headSha: item.headSha }));
    const view = await api.startShift(config({ authorizedPullRequests: pins }));
    const ended = await until(() => api.shift(view.persisted.id), (item) => item.persisted.endedAt !== undefined);
    expect(ended.persisted.jobs.map((entry) => [entry.job.repository, entry.job.number, entry.outcome])).toEqual([
      ['acme/stockroom', 1, 'repair_validated'], ['acme/ledger', 1, 'repair_validated']]);
    expect(ended.budget).toMatchObject({ charged: 2, observed: 2, selected: 2 });

    const brief = await api.brief(view.persisted.id);
    expect(brief.repositories.map((group) => [group.repository, group.discovered.length, group.processed.map((entry) => entry.job.number)]))
      .toEqual([['acme/stockroom', 2, [1]], ['acme/ledger', 2, [1]]]);
    expect(brief.unresolved.map(({ job, outcome }) => `${job.repository}#${job.number}:${outcome}`).sort())
      .toEqual(['acme/ledger#2:pr_not_authorized', 'acme/stockroom#2:pr_not_authorized']);
    const ledgerOnly = await api.brief(view.persisted.id, 'acme/ledger');
    expect(ledgerOnly.repositories.map((group) => group.repository)).toEqual(['acme/ledger']);
    expect(ledgerOnly.unresolved.map(({ job }) => job.repository)).toEqual(['acme/ledger']);
    expect(ledgerOnly.modelRequests).toEqual(brief.modelRequests);
  }, 30_000);

  it('runs a new revision, skips processed revisions and leaves a paused repository alone', async () => {
    const earlier = repairs.length;
    const moved = commit(checkouts.stock, 'a2.txt');
    pulls[7]![0] = { ...pulls[7]![0]!, headSha: moved };
    expect((await api.setRepositoryEnabled(8, false)).enabled).toBe(false);
    const discovery = await api.discoverRepository(7);
    expect(discovery.jobs.map((job) => [job.number, job.headSha === moved, job.status]).sort()).toEqual([[1, true, 'queued'], [2, false, 'queued']]);
    await expect(api.discoverRepository(8)).rejects.toMatchObject({ status: 409, code: 'repository_paused' });

    // Unpinned: every current, queued, same-repository revision in an enabled repository is eligible.
    const view = await api.startShift(config({}));
    const ended = await until(() => api.shift(view.persisted.id), (item) => item.persisted.endedAt !== undefined);
    expect(ended.persisted.jobs.map((entry) => `${entry.job.repository}#${entry.job.number}:${entry.outcome}`).sort())
      .toEqual(['acme/stockroom#1:repair_validated', 'acme/stockroom#2:already_passing']);
    // Only the new revision of #1 and the never-run #2 were executed; nothing in the paused repository ran.
    expect(repairs.slice(earlier).sort()).toEqual([`acme/stockroom#1@${moved.slice(0, 7)}`, `acme/stockroom#2@${pulls[7]![1]!.headSha.slice(0, 7)}`]);

    const history = await api.jobs({ repository: 'acme/stockroom' });
    expect(history.map((job) => [job.number, job.current, job.status])).toEqual([[1, false, 'repaired'], [2, true, 'healthy'], [1, true, 'repaired']]);
    expect((await api.jobs({ repository: 'acme/ledger' })).map((job) => job.status)).toEqual(['repaired', 'queued']);
    const brief = await api.brief(view.persisted.id);
    expect(brief.unresolved).toEqual([]);
    expect(brief.repositories.map((group) => [group.repository, group.discovered.length, group.processed.length])).toEqual([['acme/stockroom', 2, 2], ['acme/ledger', 0, 0]]);
    expect((await api.shiftRecovery(view.persisted.id)).map((event) => event.kind)).toEqual([]);
  }, 30_000);
});
