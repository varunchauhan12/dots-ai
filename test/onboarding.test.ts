import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createApi } from '../src/api.ts';
import { createOnboarding, parseRepositoryInput, policyIdFor } from '../src/onboarding.ts';
import type { PullRequest } from '../src/queue-contract.ts';
import { createQueue } from '../src/queue.ts';

const token = 'onboarding-test-token-0123456789-abcdefghij';
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = (prefix: string) => { const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix)); dirs.push(dir); return dir; };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).toString().trim();
const vitest = { 'node_modules/vitest': { resolved: 'https://registry.npmjs.org/vitest/-/vitest-4.0.0.tgz', integrity: `sha512-${Buffer.alloc(64, 7).toString('base64')}` } };
const lock = (packages: Record<string, object> = { 'node_modules/vitest': { resolved: 'https://registry.npmjs.org/vitest/-/vitest-4.0.0.tgz', integrity: `sha512-${Buffer.alloc(64, 7).toString('base64')}` } }) =>
  JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });

/** A fixture "GitHub" repository with an open PR ref, built from the given committed files. */
function upstream(files: Record<string, string>) {
  const dir = temp('tywin-upstream-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@e.invalid');
  git(dir, 'config', 'user.name', 'T');
  for (const [path, contents] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), contents); }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-b', 'fix');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src/extra.ts'), 'export const extra = 1;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'pr');
  const head = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'update-ref', 'refs/pull/1/head', head);
  return { dir, base, head };
}
const node = { 'package.json': JSON.stringify({ scripts: { test: 'vitest run', 'test:watch': 'vitest --watch', 'test:e2e': 'playwright test', lint: 'eslint .' } }),
  'package-lock.json': lock(), 'src/index.ts': 'export const x = 1;\n', 'src/index.test.ts': 'test\n', 'packages/api/src/server.ts': 'x\n', 'README.md': '#\n' };

function fixture(remotes: Record<string, string>, options: { identity?: (name: string) => Promise<{ id: number; name: string }> } = {}) {
  const root = temp('tywin-onboard-root-');
  const ids = new Map(Object.keys(remotes).map((name, index) => [name, 100 + index]));
  const pulls: Record<number, PullRequest[]> = {};
  const github = {
    repository: options.identity ?? (async (name: string) => { if (!ids.has(name)) throw new Error('github_http_404'); return { id: ids.get(name)!, name }; }),
    openPulls: async (_name: string, id: number) => pulls[id] ?? [],
  };
  const fetched: string[] = [];
  // Stands in for github.com: same refspecs as githubGitSource, from a local fixture instead of the network.
  const source = {
    clone(name: string, destination: string) {
      git(dirname(destination), 'clone', '-q', '--no-checkout', remotes[name]!, destination);
      git(destination, 'remote', 'set-url', 'origin', `https://github.com/${name}.git`);
      this.fetch(destination, name);
    },
    fetch(checkout: string, name = Object.keys(remotes).find((item) => checkout.endsWith(item.replace('/', '--')))!) {
      fetched.push(name);
      git(checkout, 'fetch', '-q', remotes[name]!, '+HEAD:refs/remotes/origin/HEAD-commit', '+refs/heads/*:refs/remotes/origin/*', '+refs/pull/*/head:refs/remotes/origin/pull/*');
    },
  };
  const queue = createQueue(root, github, (async () => { throw new Error('unexpected_repair'); }) as never);
  const managed = join(root, 'tywin-repositories');
  const onboarding = createOnboarding({ root, managed, github, queue, source, reserved: () => ['stockroom'] });
  const app = createApi({ root, token, policies: new Map([['stockroom', '/operator/stockroom.policy.json']]), queue,
    shift: { start: vi.fn(), resume: vi.fn(), stop: vi.fn() } as never, onboarding: { ...onboarding, credentials: false } });
  const post = async (path: string, body: unknown) => {
    const response = await app.request(path, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  return { root, managed, onboarding, queue, app, post, pulls, ids, fetched };
}
const approval = (proposal: Record<string, any>, overrides: object = {}) => ({ repository: proposal.repository, revision: proposal.revision,
  editable: proposal.suggested.editable, tests: proposal.suggested.tests, install: proposal.suggested.install, loopback: proposal.suggested.loopback,
  testTimeoutSeconds: proposal.suggested.testTimeoutSeconds, model: proposal.suggested.model, ...overrides });

describe('repository input', () => {
  test.each([
    ['acme/stock', 'acme/stock'], ['Acme/Stock.Room', 'acme/stock.room'], ['https://github.com/acme/stock', 'acme/stock'],
    ['https://github.com/acme/stock.git', 'acme/stock'], ['  https://github.com/acme/stock/  ', 'acme/stock'],
  ])('accepts %s', (input, name) => expect(parseRepositoryInput(input)).toBe(name));
  test.each([
    ['http://github.com/acme/stock', 'unsupported_repository_url'], ['git@github.com:acme/stock.git', 'unsupported_repository_url'],
    ['ssh://git@github.com/acme/stock', 'repository_url_has_credentials'], ['https://user:pw@github.com/acme/stock', 'repository_url_has_credentials'],
    ['https://ghp_x@github.com/acme/stock', 'repository_url_has_credentials'], ['https://gitlab.com/acme/stock', 'unsupported_repository_host'],
    ['https://github.com.evil.example/acme/stock', 'unsupported_repository_host'], ['https://github.com:444/acme/stock', 'unsupported_repository_host'],
    ['https://github.com/acme/stock/tree/main', 'invalid_repository_input'], ['https://github.com/acme/stock?x=1', 'invalid_repository_input'],
    ['file:///etc/passwd', 'unsupported_repository_url'], ['../../etc', 'invalid_github_repository'], ['acme/stock;rm -rf /', 'invalid_repository_input'],
    ['/Users/me/repo', 'invalid_github_repository'], ['', 'invalid_repository_input'], [42, 'invalid_repository_input'],
  ])('rejects %s', (input, code) => expect(() => parseRepositoryInput(input)).toThrow(code));
});

describe('onboarding', () => {
  test('inspects without a working tree, approves a conservative policy, registers and discovers PRs', async () => {
    const remote = upstream(node);
    const { post, managed, root, pulls, ids, app, onboarding } = fixture({ 'acme/stock': remote.dir });
    pulls[ids.get('acme/stock')!] = [{ repositoryId: ids.get('acme/stock')!, number: 1, title: 'Fix', baseSha: remote.base, headSha: remote.head, headRepositoryId: ids.get('acme/stock')! }];

    const inspected = await post('/api/onboarding/inspect', { repository: 'https://github.com/acme/stock.git' });
    expect(inspected.status).toBe(200);
    const proposal = inspected.body;
    expect(proposal).toMatchObject({ repository: 'acme/stock', revision: remote.base, defaultBranch: 'main', packageManager: 'npm', lockfileVersion: 3,
      policyId: 'gh-acme-stock', problems: [], dependencies: { total: 1, unsupported: 0 },
      editableCandidates: [{ path: 'packages/api/src/', files: 1, conventional: true }, { path: 'src/', files: 1, conventional: true }],
      suggested: { tests: ['test'], install: true, loopback: false, testTimeoutSeconds: 90, model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 } } });
    expect(proposal.testScripts.map((item: any) => [item.name, item.supported])).toEqual([['test', true], ['test:e2e', false], ['test:watch', false]]);
    expect(proposal.editableCandidates.every((item: any) => item.conventional)).toBe(true);
    expect(proposal.warnings.join(' ')).toMatch(/not in the local npm cache/);
    // No working tree, no executable repository content: only Git metadata exists in the managed checkout.
    expect(readdirSync(join(managed, 'acme--stock'))).toEqual(['.git']);

    expect((await post('/api/onboarding/approve', approval(proposal, { revision: remote.head }))).body.error).toBe('onboarding_revision_changed');
    expect((await post('/api/onboarding/approve', approval(proposal, { editable: ['src/', '/etc/'] }))).body.error).toBe('invalid_onboarding_approval');
    expect((await post('/api/onboarding/approve', approval(proposal, { tests: ['test:e2e'] }))).body.error).toBe('invalid_onboarding_approval');
    expect((await post('/api/onboarding/approve', approval(proposal, { model: { attemptsPerRole: 3, requestsPerAttempt: 1, timeoutSeconds: 45 } }))).body.error).toBe('invalid_onboarding_approval');
    expect((await post('/api/onboarding/approve', { ...approval(proposal), repository: '/tmp/x' })).body.error).toBe('invalid_github_repository');
    expect((await post('/api/onboarding/approve', { ...approval(proposal), checkout: '/tmp/x' })).body.error).toBe('invalid_onboarding_approval');

    const approved = await post('/api/onboarding/approve', approval(proposal, { editable: ['src/'] }));
    expect(approved.status).toBe(201);
    expect(approved.body).toMatchObject({ policyId: 'gh-acme-stock', revision: remote.base, discovery: { open: 1 },
      repository: { name: 'acme/stock', enabled: true, policy: { editable: ['src/'], tests: ['test'], install: true, loopback: false,
        model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 }, repository: join(managed, 'acme--stock') } } });
    const file = join(root, '.tywin', 'onboarding', 'gh-acme-stock.policy.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8')).revision).toBe(remote.base);
    expect(onboarding.policies()).toEqual(new Map([['gh-acme-stock', file]]));

    // The generated alias is immediately listed with readiness, and the discovered PR head is available locally.
    const policies = await (await app.request('/api/policies', { headers: { Authorization: `Bearer ${token}` } })).json() as any[];
    expect(policies.map((item) => [item.policyId, item.ready, item.registered?.enabled])).toEqual([['gh-acme-stock', true, true], ['stockroom', false, undefined]]);
    const jobs = await (await app.request('/api/jobs', { headers: { Authorization: `Bearer ${token}` } })).json() as any[];
    expect(jobs.map((job) => [job.repository, job.number, job.status, job.headSha])).toEqual([['acme/stock', 1, 'queued', remote.head]]);
    expect(git(join(managed, 'acme--stock'), 'cat-file', '-t', remote.head)).toBe('commit');

    expect((await post('/api/onboarding/inspect', { repository: 'acme/stock' })).body.error).toBe('repository_already_registered');
    expect((await post('/api/onboarding/approve', approval(proposal))).body.error).toBe('repository_already_registered');
  });

  test('refuses inaccessible repositories and malformed input before touching the managed directory', async () => {
    const { post, managed } = fixture({});
    expect(await post('/api/onboarding/inspect', { repository: 'acme/private' })).toEqual({ status: 404, body: { error: 'repository_not_found_or_private' } });
    expect((await post('/api/onboarding/inspect', { repository: 'https://user:token@github.com/acme/x' })).status).toBe(400);
    expect((await post('/api/onboarding/inspect', { repository: 'https://gitlab.com/acme/x' })).body.error).toBe('unsupported_repository_host');
    expect((await post('/api/onboarding/inspect', { repository: 'acme/x', path: '/etc' })).body.error).toBe('invalid_repository_input');
    expect((await post('/api/onboarding/approve', { repository: 'acme/x' })).body.error).toBe('invalid_onboarding_approval');
    expect(readdirSync(managed)).toEqual([]);
  });

  test('reports a credential or rate-limit failure from the GitHub identity check', async () => {
    const { post } = fixture({ 'acme/stock': upstream(node).dir }, { identity: async () => { throw new Error('github_http_403'); } });
    expect(await post('/api/onboarding/inspect', { repository: 'acme/stock' })).toEqual({ status: 502, body: { error: 'github_http_403' } });
  });

  test.each([
    ['no package.json', { 'src/a.ts': 'x' }, ['package_json_missing', 'lockfile_missing']],
    ['yarn project', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'yarn.lock': '', 'src/a.ts': 'x' }, ['unsupported_package_manager', 'lockfile_missing']],
    ['pnpm packageManager', { 'package.json': JSON.stringify({ packageManager: 'pnpm@9.0.0', scripts: { test: 'vitest run' } }), 'package-lock.json': lock(), 'src/a.ts': 'x' }, ['unsupported_package_manager']],
    ['jest runner', { 'package.json': JSON.stringify({ scripts: { test: 'jest' } }), 'package-lock.json': lock(), 'src/a.ts': 'x' }, ['unsupported_test_runner']],
    ['shell in test script', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run && curl evil' } }), 'package-lock.json': lock(), 'src/a.ts': 'x' }, ['unsupported_test_runner']],
    ['no test script', { 'package.json': JSON.stringify({ scripts: { build: 'tsc' } }), 'package-lock.json': lock(), 'src/a.ts': 'x' }, ['test_script_missing']],
    ['git dependency', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'package-lock.json': lock({ ...vitest, 'node_modules/x': { resolved: 'git+ssh://git@github.com/a/x.git' } }), 'src/a.ts': 'x' }, ['unsupported_dependency_source']],
    ['vitest not installed', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'package-lock.json': lock({}), 'src/a.ts': 'x' }, ['vitest_not_locked']],
    ['frontend/backend without a root package', { 'frontend/package.json': '{}', 'frontend/package-lock.json': lock(), 'backend/src/a.ts': 'x' }, ['package_json_not_at_root', 'lockfile_missing']],
    ['vitest watch only', { 'package.json': JSON.stringify({ scripts: { test: 'vitest watch', 'test:ui': 'vitest --ui' } }), 'package-lock.json': lock(), 'src/a.ts': 'x' }, ['unsupported_test_runner']],
    ['env file tracked', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'package-lock.json': lock(), 'src/a.ts': 'x', '.env': 'SECRET=1' }, ['unsafe_tracked_path']],
    ['old lockfile', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'package-lock.json': JSON.stringify({ lockfileVersion: 1, dependencies: {} }), 'src/a.ts': 'x' }, ['unsupported_lockfile_version']],
    ['no editable sources', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'package-lock.json': lock(), 'tests/a.test.ts': 'x', 'config/a.ts': 'x' }, ['no_editable_sources']],
  ])('detects an unsupported project: %s', async (_label, files, problems) => {
    const remote = upstream(files as Record<string, string>);
    const { post } = fixture({ 'acme/odd': remote.dir });
    const proposal = (await post('/api/onboarding/inspect', { repository: 'acme/odd' })).body;
    expect(proposal.problems).toEqual(problems);
    const refused = await post('/api/onboarding/approve', approval(proposal, { tests: ['test'], editable: ['src/'] }));
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe(problems[0]);
  });

  test('refetches managed checkouts so new PR heads can run, and never shadows operator aliases', async () => {
    const remote = upstream(node);
    const { post, onboarding, managed } = fixture({ 'acme/stock': remote.dir });
    const proposal = (await post('/api/onboarding/inspect', { repository: 'acme/stock' })).body;
    expect((await post('/api/onboarding/approve', approval(proposal))).status).toBe(201);
    git(remote.dir, 'checkout', '-q', 'fix');
    writeFileSync(join(remote.dir, 'src/later.ts'), 'later\n');
    git(remote.dir, 'add', '.');
    git(remote.dir, 'commit', '-q', '-m', 'later');
    const later = git(remote.dir, 'rev-parse', 'HEAD');
    git(remote.dir, 'update-ref', 'refs/pull/1/head', later);
    expect(onboarding.managedNames()).toEqual(['acme/stock']);
    expect(onboarding.refresh(onboarding.managedNames())).toEqual([]);
    expect(git(join(managed, 'acme--stock'), 'rev-parse', 'refs/remotes/origin/pull/1')).toBe(later);
    expect(policyIdFor('acme/stockroom')).toBe('gh-acme-stockroom');
  });

  test('refuses a managed directory inside the Tywin state directory', () => {
    const root = temp('tywin-onboard-bad-');
    const queue = { status: vi.fn(), register: vi.fn(), discover: vi.fn() };
    expect(() => createOnboarding({ root, managed: join(root, '.tywin', 'repos'), github: {} as never, queue: queue as never }))
      .toThrow('invalid_managed_directory');
    expect(existsSync(join(root, '.tywin', 'repos'))).toBe(true);
  });
});

describe('compatibility audit', () => {
  test.each([
    ['vitest run', null], ['vitest', null], ['npx vitest run --project api', null], ['vitest --run --coverage', null], ['vitest run --reporter=verbose', null],
    ['vitest watch', /does not run the test suite once/], ['vitest --watch', /Watch/], ['vitest --ui', /Watch/], ['vitest bench', /does not run/],
    ['jest', /Only Vitest/], ['cross-env CI=1 vitest run', /Only Vitest/], ['vitest run && echo ok', /Shell operators/], ['vitest run $(id)', /Shell operators/],
  ])('test script %s', async (command, expected) => {
    const { supportedVitestScript } = await import('../src/onboarding.ts');
    const reason = supportedVitestScript(command);
    if (expected === null) expect(reason).toBeNull(); else expect(reason).toMatch(expected);
  });

  test('offers frontend/backend, flat and root-level code layouts, suggesting only conventional folders', async () => {
    const remote = upstream({ 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }), 'package-lock.json': lock(),
      'backend/src/app.ts': 'x', 'frontend/src/main.tsx': 'x', 'api/routes/users.js': 'x', 'server.js': 'x', 'vite.config.ts': 'x', 'tests/a.test.ts': 'x', 'scripts/x.js': 'x' });
    const { post } = fixture({ 'acme/layout': remote.dir });
    const proposal = (await post('/api/onboarding/inspect', { repository: 'acme/layout' })).body;
    expect(proposal.problems).toEqual([]);
    expect(proposal.editableCandidates.map((item: any) => [item.path, item.conventional])).toEqual([
      ['api/', false], ['backend/src/', true], ['frontend/src/', true], ['server.js', false]]);
    expect(proposal.suggested.editable).toEqual(['backend/src/', 'frontend/src/']);
    expect(proposal.testScripts).toEqual([{ name: 'test', command: 'vitest', supported: true, reason: null }]);
    const approved = await post('/api/onboarding/approve', approval(proposal, { editable: ['api/', 'server.js'] }));
    expect([approved.status, approved.body.repository?.policy.editable]).toEqual([201, ['api/', 'server.js']]);
  });

  test('suggests a non-conventional folder when it is the only code location, and accepts the yarnpkg registry', async () => {
    const remote = upstream({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
      'package-lock.json': lock({ ...vitest, 'node_modules/y': { resolved: 'https://registry.yarnpkg.com/y/-/y-1.0.0.tgz', integrity: `sha512-${Buffer.alloc(64, 9).toString('base64')}` } }),
      'routes/index.js': 'x' });
    const { post } = fixture({ 'acme/flat': remote.dir });
    const proposal = (await post('/api/onboarding/inspect', { repository: 'acme/flat' })).body;
    expect(proposal.problems).toEqual([]);
    expect(proposal.dependencies).toMatchObject({ total: 2, unsupported: 0 });
    expect(proposal.suggested.editable).toEqual(['routes/']);
  });
});

describe('dependency preparation input', () => {
  test('reads only committed manifests from the managed checkout', async () => {
    const remote = upstream({ ...node, 'packages/api/package.json': '{"name":"api"}', 'node_modules/x/package.json': '{}' });
    const { post, managed } = fixture({ 'acme/stock': remote.dir });
    expect((await post('/api/onboarding/inspect', { repository: 'acme/stock' })).status).toBe(200);
    const { dependencyManifests, managedCheckout } = await import('../src/onboarding.ts');
    const manifests = dependencyManifests(managedCheckout(managed, 'https://github.com/acme/stock'));
    expect(manifests.revision).toBe(remote.base);
    expect(manifests.files.map((file) => file.path)).toEqual(['package-lock.json', 'package.json', 'packages/api/package.json']);
    expect(() => managedCheckout(managed, '../../etc')).toThrow('invalid_github_repository');
  });
});
