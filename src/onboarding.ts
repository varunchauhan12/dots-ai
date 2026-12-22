/**
 * Frontend-guided onboarding of a GitHub repository (Node.js/npm + Vitest only).
 *
 * The browser supplies only a GitHub repository identifier and, after review, the choices to approve. It never
 * supplies a filesystem path or a command. The API server owns one operator-authorized managed directory
 * (TYWIN_MANAGED_REPOSITORIES); checkouts live at <managed>/<owner>--<repo>, derived from the validated name.
 *
 * Onboarding never executes repository code: clones are `--no-checkout` (no working tree, no filters, no hooks),
 * Git runs with system/global config disabled and only the https transport allowed, and project configuration is
 * read from committed blobs with `git show`. Dependencies are not installed. The npm cache is inspected by
 * content hash only, so the operator can see whether the sandboxed `npm ci --offline` will succeed.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { editablePath, safePath } from './external-policy.ts';
import type { Policy } from './external-policy.ts';
import { commitSha, repositoryName } from './github.ts';
import type { GitHub } from './github.ts';
import type { createQueue } from './queue.ts';

export const ONBOARDING_LIMITS = {
  attemptsPerRole: [1, 2], requestsPerAttempt: [1, 2], timeoutSeconds: [30, 120], testTimeoutSeconds: [30, 600],
} as const;
export const ONBOARDING_DEFAULTS = { model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 }, testTimeoutSeconds: 90, loopback: false };

const SOURCE_DIRS = new Set(['src', 'lib', 'app', 'source', 'server', 'client', 'components', 'pages']);
const TEST_SCRIPT = /^test(?::[a-zA-Z0-9_-]+)?$/;
// Mirrors src/external-git.ts snapshotCommit: what a run can check out.
const MAX_FILES = 2_000;
const MAX_BYTES = 24 * 1024 * 1024;
const UNSAFE_PART = /^\.{1,2}$|^\.git$|^\.tywin(?:-|$)|^node_modules$|^\.npmrc$|^\.env(?:\.|$)/i;
// Registries whose tarballs npm stores in its content-addressed cache by integrity (offline installs need only the cache).
const REGISTRIES = ['https://registry.npmjs.org/', 'https://registry.yarnpkg.com/'];

/**
 * The runner appends `-- --reporter=json --outputFile=...` and runs with CI=true and no TTY, so Vitest runs once
 * even without `run`. Watch, UI and non-test subcommands never finish, and shell operators would run other code.
 */
export function supportedVitestScript(command: string): string | null {
  if (/[;&|`$<>()\n\\'"]/.test(command)) return 'Shell operators, quotes and substitutions are not supported in test scripts.';
  const tokens = command.trim().split(/\s+/);
  if (tokens[0] === 'npx') tokens.shift();
  if (tokens[0] !== 'vitest') return 'Only Vitest test scripts are supported (for example `vitest run`).';
  const [subcommand] = tokens.slice(1).filter((token) => !token.startsWith('-'));
  if (subcommand !== undefined && subcommand !== 'run' && /^(?:watch|dev|bench|list|init|serve|typecheck)$/.test(subcommand)) {
    return `\`vitest ${subcommand}\` does not run the test suite once.`;
  }
  if (tokens.some((token) => /^(?:--watch|-w|--ui|--outputFile(?:=.*)?|--standalone)$/.test(token))) {
    return 'Watch, UI and output-file flags conflict with how Tywin records results.';
  }
  return null;
}

export type ProblemCode = 'package_json_missing' | 'package_json_invalid' | 'unsupported_package_manager' | 'lockfile_missing' |
  'unsupported_lockfile_version' | 'unsupported_dependency_source' | 'test_script_missing' | 'unsupported_test_runner' |
  'no_editable_sources' | 'unsupported_git_entry' | 'unsupported_tree_size' | 'package_json_not_at_root' | 'unsafe_tracked_path' | 'vitest_not_locked';
export interface TestScript { name: string; command: string; supported: boolean; reason: string | null }
/** `conventional` folders (src/, lib/, app/ …) are suggested; other code folders and root files are offered unchecked. */
export interface EditableCandidate { path: string; files: number; conventional: boolean }
export interface OnboardingProposal {
  repository: string;
  githubId: number;
  defaultBranch: string;
  revision: string;
  policyId: string;
  checkout: string;
  packageManager: 'npm' | null;
  lockfileVersion: number | null;
  dependencies: { total: number; cached: number; missing: number; unsupported: number };
  testScripts: TestScript[];
  editableCandidates: EditableCandidate[];
  /** Blocking problems: approval is refused until they are fixed in the repository. */
  problems: ProblemCode[];
  /** Non-blocking prerequisites shown to the operator, e.g. an incomplete offline npm cache. */
  warnings: string[];
  suggested: { editable: string[]; tests: string[]; install: boolean; loopback: boolean; testTimeoutSeconds: number; model: NonNullable<Policy['model']> };
}
export interface OnboardingApproval {
  repository: string;
  revision: string;
  editable: string[];
  tests: string[];
  install: boolean;
  loopback: boolean;
  testTimeoutSeconds: number;
  model: NonNullable<Policy['model']>;
}

/** Accepts `owner/repo` or a canonical `https://github.com/owner/repo[.git][/]` URL. Everything else is refused. */
export function parseRepositoryInput(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid_repository_input');
  const input = value.trim();
  if (!input || input.length > 200 || /[\s\\?#%]/.test(input)) throw new Error('invalid_repository_input');
  // SSH addresses need keys Tywin does not use; anything else with `@` embeds a credential or user name.
  if (/^git@/i.test(input)) throw new Error('unsupported_repository_url');
  if (input.includes('@')) throw new Error('repository_url_has_credentials');
  if (!input.includes(':')) return repositoryName(input);
  let url: URL;
  try { url = new URL(input); } catch { throw new Error('invalid_repository_input'); }
  if (url.protocol !== 'https:') throw new Error('unsupported_repository_url');
  if (url.username || url.password) throw new Error('repository_url_has_credentials');
  if (url.hostname !== 'github.com' || url.port) throw new Error('unsupported_repository_host');
  const match = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.pathname);
  if (!match) throw new Error('invalid_repository_input');
  return repositoryName(`${match[1]}/${match[2]}`);
}

export const policyIdFor = (name: string) => `gh-${name.replace(/[^a-z0-9_-]+/g, '-')}`.slice(0, 64);

type GitSource = {
  /** Creates a no-checkout clone of `name` at `destination` with origin https://github.com/<name>.git. */
  clone(name: string, destination: string): void;
  /** Fetches the default branch and every open PR head into the existing checkout. */
  fetch(checkout: string): void;
};

const gitEnv = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false',
  GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1' };
const safety = ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'core.symlinks=false',
  '-c', 'submodule.recurse=false', '-c', 'credential.helper='];

function run(args: string[], options: { cwd?: string; env?: Record<string, string>; timeout?: number; failure: string }) {
  const result = spawnSync('/usr/bin/git', ['--no-pager', ...safety, ...args], { cwd: options.cwd, env: { ...gitEnv, ...options.env },
    timeout: options.timeout ?? 20_000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(options.failure);
  return result.stdout;
}

/** HTTPS GitHub transport. A token, when configured, travels in the environment (never argv) as an extra header. */
export function githubGitSource(token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN): GitSource {
  const env: Record<string, string> = token ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` } : {};
  return {
    clone(name, destination) {
      run(['clone', '--quiet', '--no-checkout', '--no-tags', '--single-branch', `https://github.com/${name}.git`, destination],
        { env, timeout: 180_000, failure: 'repository_clone_failed' });
      this.fetch(destination);
    },
    fetch(checkout) {
      run(['fetch', '--quiet', '--no-tags', '--prune', 'origin', '+HEAD:refs/remotes/origin/HEAD-commit', '+refs/heads/*:refs/remotes/origin/*',
        '+refs/pull/*/head:refs/remotes/origin/pull/*'], { cwd: checkout, env, timeout: 180_000, failure: 'repository_fetch_failed' });
    },
  };
}

/** npm's os/cpu matching: positive lists must include the value, `!x` entries exclude it. */
function platformMatches(list: unknown, value: string) {
  if (!Array.isArray(list) || !list.length) return true;
  const values = list.filter((item): item is string => typeof item === 'string');
  if (values.includes(`!${value}`)) return false;
  const positive = values.filter((item) => !item.startsWith('!'));
  return !positive.length || positive.includes(value);
}

function cachePath(integrity: string): string | null {
  const [algorithm, digest] = integrity.split(/\s+/)[0]!.split('-', 2);
  if (!digest || !['sha512', 'sha1'].includes(algorithm!)) return null;
  const hex = Buffer.from(digest, 'base64').toString('hex');
  return join(homedir(), '.npm', '_cacache', 'content-v2', algorithm!, hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
}

export function createOnboarding(options: {
  root: string;
  /** Operator-authorized managed directory. Must be outside `<root>/.tywin`. */
  managed: string;
  github: GitHub;
  queue: Pick<ReturnType<typeof createQueue>, 'status' | 'register' | 'discover'>;
  source?: GitSource;
  /** Static, operator-maintained aliases; generated aliases never shadow them. */
  reserved?: () => Iterable<string>;
  credentials?: boolean;
}) {
  const root = realpathSync(options.root);
  const state = join(root, '.tywin');
  const source = options.source ?? githubGitSource();
  const directory = join(state, 'onboarding');
  const registryFile = join(directory, 'policies.json');
  mkdirSync(options.managed, { recursive: true, mode: 0o700 });
  const managed = realpathSync(options.managed);
  const inside = relative(state, managed);
  if (!inside.startsWith('..') || isAbsolute(inside)) throw new Error('invalid_managed_directory');
  if (lstatSync(managed).uid !== process.getuid?.()) throw new Error('invalid_managed_directory');

  type Entry = { file: string; repository: string };
  const readRegistry = (): Record<string, Entry> => {
    try { return JSON.parse(readFileSync(registryFile, 'utf8')) as Record<string, Entry>; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  };
  const writePrivate = (path: string, value: object) => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };
  const checkoutFor = (name: string) => join(managed, name.replace('/', '--'));

  async function access(name: string) {
    try { return await options.github.repository(name); }
    catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'github_http_404' || code === 'github_http_401') throw new Error(options.credentials ? 'repository_not_accessible' : 'repository_not_found_or_private');
      throw error;
    }
  }

  /** Clones or refreshes the managed checkout. Only names validated by parseRepositoryInput reach this. */
  function prepare(name: string) {
    const checkout = checkoutFor(name);
    if (!existsSync(checkout)) {
      const staging = `${checkout}.partial-${process.pid}-${Date.now()}`;
      source.clone(name, staging);
      renameSync(staging, checkout);
    } else {
      const origin = run(['config', '--local', '--get', 'remote.origin.url'], { cwd: checkout, failure: 'managed_checkout_conflict' }).toString().trim();
      if (origin.replace(/\.git$/, '').toLowerCase() !== `https://github.com/${name}`) throw new Error('managed_checkout_conflict');
      source.fetch(checkout);
    }
    return checkout;
  }

  function inspect(name: string, githubId: number, checkout: string): OnboardingProposal {
    const git = (args: string[], failure = 'revision_unavailable') => run(args, { cwd: checkout, failure });
    const head = git(['rev-parse', '--verify', '--end-of-options', 'refs/remotes/origin/HEAD-commit^{commit}']).toString().trim();
    if (!commitSha.test(head)) throw new Error('revision_unavailable');
    let defaultBranch = 'HEAD';
    try {
      defaultBranch = git(['for-each-ref', '--points-at', head, '--format=%(refname:lstrip=3)', 'refs/remotes/origin/'], 'revision_unavailable').toString()
        .split('\n').find((ref) => ref && !ref.startsWith('pull/') && ref !== 'HEAD' && ref !== 'HEAD-commit') ?? 'HEAD';
    } catch { /* label only */ }
    const show = (path: string) => { try { return git(['show', '--end-of-options', `${head}:${path}`]).toString('utf8'); } catch { return null; } };
    const entries = git(['ls-tree', '-rlz', '--full-tree', head]).toString().split('\0').filter(Boolean);
    const problems = new Set<ProblemCode>();
    const warnings: string[] = [];
    if (!entries.length || entries.length > MAX_FILES) problems.add('unsupported_tree_size');
    const files: string[] = [];
    let bytes = 0;
    for (const entry of entries) {
      const match = /^(\d{6}) (\w+) [a-f0-9]+\s+(\d+|-)\t([\s\S]+)$/.exec(entry);
      if (!match || !['100644', '100755'].includes(match[1]!)) { problems.add('unsupported_git_entry'); continue; }
      const path = match[4]!;
      bytes += Number(match[3]);
      if (path.split('/').some((part) => !part || UNSAFE_PART.test(part)) || /[\x00-\x1f\\]/.test(path)) problems.add('unsafe_tracked_path');
      files.push(path);
    }
    if (bytes > MAX_BYTES) problems.add('unsupported_tree_size');

    const manifestText = show('package.json');
    let scripts: Record<string, unknown> = {};
    let packageManager: OnboardingProposal['packageManager'] = null;
    if (manifestText === null) problems.add(files.some((file) => /^[^/]+(?:\/[^/]+)?\/package\.json$/.test(file)) ? 'package_json_not_at_root' : 'package_json_missing');
    else {
      try {
        const manifest = JSON.parse(manifestText) as { scripts?: Record<string, unknown>; packageManager?: unknown };
        scripts = manifest.scripts && typeof manifest.scripts === 'object' ? manifest.scripts : {};
        if (typeof manifest.packageManager === 'string' && !manifest.packageManager.startsWith('npm@')) problems.add('unsupported_package_manager');
        else packageManager = 'npm';
      } catch { problems.add('package_json_invalid'); }
    }
    const lockText = show('package-lock.json');
    let lockfileVersion: number | null = null;
    let vitestLocked = true;
    const dependencies = { total: 0, cached: 0, missing: 0, unsupported: 0 };
    if (lockText === null) {
      if (files.some((file) => ['yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock'].includes(file))) problems.add('unsupported_package_manager');
      problems.add('lockfile_missing');
    } else {
      try {
        const lock = JSON.parse(lockText) as { lockfileVersion?: number; packages?: Record<string, { resolved?: string; integrity?: string; link?: boolean; optional?: boolean; os?: unknown; cpu?: unknown }> };
        lockfileVersion = typeof lock.lockfileVersion === 'number' ? lock.lockfileVersion : null;
        if (!lockfileVersion || lockfileVersion < 2 || !lock.packages) problems.add('unsupported_lockfile_version');
        else if (!Object.keys(lock.packages).some((key) => key === 'node_modules/vitest' || key.endsWith('/node_modules/vitest'))) vitestLocked = false;
        for (const [key, entry] of Object.entries(lock.packages ?? {})) {
          if (!key || entry.link || entry.resolved === undefined) continue; // root, workspace links and bundled deps
          // npm skips optional packages built for another platform, so they need no cache entry.
          if (entry.optional && !(platformMatches(entry.os, process.platform) && platformMatches(entry.cpu, process.arch))) continue;
          dependencies.total++;
          const path = REGISTRIES.some((registry) => entry.resolved!.startsWith(registry)) && entry.integrity ? cachePath(entry.integrity) : null;
          if (!path) { dependencies.unsupported++; continue; }
          if (existsSync(path)) dependencies.cached++; else dependencies.missing++;
        }
        if (dependencies.unsupported) problems.add('unsupported_dependency_source');
      } catch { problems.add('unsupported_lockfile_version'); }
    }
    if (dependencies.missing) {
      warnings.push(`${dependencies.missing} of ${dependencies.total} locked dependencies are not in the local npm cache. Runs install offline, so tests will stop at installation until the cache is prepared.`);
    }

    const testScripts: TestScript[] = Object.entries(scripts).filter(([name]) => TEST_SCRIPT.test(name)).map(([name, command]) => {
      const text = typeof command === 'string' ? command.trim() : '';
      const reason = text ? supportedVitestScript(text) : 'The script is empty.';
      return { name, command: text.slice(0, 200), supported: reason === null, reason };
    }).sort((a, b) => a.name.localeCompare(b.name));
    if (manifestText !== null && !testScripts.length) problems.add('test_script_missing');
    else if (testScripts.length && !testScripts.some((script) => script.supported)) problems.add('unsupported_test_runner');
    else if (testScripts.some((script) => script.supported) && lockText !== null && !vitestLocked) problems.add('vitest_not_locked');

    // Conventional folders (src/, backend/src/, packages/api/src/) are suggested. Code elsewhere, such as routes/ or a
    // root-level server.js, is offered for the operator to opt into. The runner's editablePath rules decide eligibility.
    const counts = new Map<string, { files: number; conventional: boolean }>();
    for (const file of files) {
      const parts = file.split('/');
      const index = parts.slice(0, Math.min(3, parts.length - 1)).findIndex((part) => SOURCE_DIRS.has(part));
      const candidate = index !== -1 ? `${parts.slice(0, index + 1).join('/')}/` : parts.length === 1 ? file : `${parts[0]}/`;
      if (!safePath(candidate.replace(/\/$/, '')) || !editablePath({ editable: [candidate] } as Policy, file)) continue;
      const current = counts.get(candidate) ?? { files: 0, conventional: index !== -1 };
      counts.set(candidate, { ...current, files: current.files + 1 });
    }
    const editableCandidates = [...counts].map(([path, value]) => ({ path, ...value })).sort((a, b) => a.path.localeCompare(b.path));
    if (!editableCandidates.length) problems.add('no_editable_sources');
    const conventional = editableCandidates.filter((item) => item.conventional);

    const reserved = new Set(options.reserved?.() ?? []);
    let policyId = policyIdFor(name);
    if (reserved.has(policyId)) policyId = `${policyId.slice(0, 56)}-${createHash('sha256').update(name).digest('hex').slice(0, 7)}`;
    return {
      repository: name, githubId, defaultBranch, revision: head, policyId, checkout, packageManager, lockfileVersion, dependencies,
      testScripts, editableCandidates, problems: [...problems], warnings,
      suggested: { editable: (conventional.length ? conventional : editableCandidates.filter((item) => item.path.endsWith('/'))).map((item) => item.path), tests: testScripts.filter((item) => item.supported).slice(0, 1).map((item) => item.name),
        install: lockText !== null, loopback: ONBOARDING_DEFAULTS.loopback, testTimeoutSeconds: ONBOARDING_DEFAULTS.testTimeoutSeconds, model: { ...ONBOARDING_DEFAULTS.model } },
    };
  }

  async function assertNew(name: string) {
    if ((await options.queue.status()).repositories.some((item) => item.name === name)) throw new Error('repository_already_registered');
  }

  return {
    managed,
    /** Generated aliases → private policy files. */
    policies(): Map<string, string> {
      return new Map(Object.entries(readRegistry()).filter(([, entry]) => typeof entry?.file === 'string' && entry.file.startsWith(`${directory}/`))
        .map(([alias, entry]) => [alias, entry.file]));
    },
    /** Repositories whose checkout this server manages. */
    managedNames(): string[] {
      return Object.values(readRegistry()).map((entry) => entry.repository).filter((name) => typeof name === 'string');
    },
    async inspect(input: unknown): Promise<OnboardingProposal> {
      const name = parseRepositoryInput(input);
      await assertNew(name);
      const identity = await access(name);
      return inspect(name, identity.id, prepare(name));
    },
    async approve(body: Record<string, unknown>) {
      const keys = ['repository', 'revision', 'editable', 'tests', 'install', 'loopback', 'testTimeoutSeconds', 'model'];
      if (Object.keys(body).length !== keys.length || !keys.every((key) => Object.hasOwn(body, key))) throw new Error('invalid_onboarding_approval');
      const name = parseRepositoryInput(body.repository);
      await assertNew(name);
      const checkout = checkoutFor(name);
      if (!existsSync(checkout)) throw new Error('onboarding_not_inspected');
      const identity = await access(name);
      // Re-read the committed configuration from the managed checkout; nothing the browser sent is trusted as a fact.
      const proposal = inspect(name, identity.id, checkout);
      const approval = body as unknown as OnboardingApproval;
      if (typeof approval.revision !== 'string' || approval.revision !== proposal.revision) throw new Error('onboarding_revision_changed');
      if (proposal.problems.length) throw new Error(proposal.problems[0]!);
      const strings = (value: unknown) => Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every((item) => typeof item === 'string') && new Set(value).size === value.length;
      const editable = new Set(proposal.editableCandidates.map((item) => item.path));
      const tests = new Set(proposal.testScripts.filter((item) => item.supported).map((item) => item.name));
      const within = (value: unknown, [min, max]: readonly [number, number]) => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
      const model = approval.model as unknown as Record<string, unknown>;
      if (!strings(approval.editable) || !approval.editable.every((path) => editable.has(path)) ||
          !strings(approval.tests) || !approval.tests.every((script) => tests.has(script)) ||
          typeof approval.install !== 'boolean' || typeof approval.loopback !== 'boolean' || (approval.install && proposal.lockfileVersion === null) ||
          !within(approval.testTimeoutSeconds, ONBOARDING_LIMITS.testTimeoutSeconds) ||
          !model || typeof model !== 'object' || Object.keys(model).length !== 3 ||
          !within(model.attemptsPerRole, ONBOARDING_LIMITS.attemptsPerRole) || !within(model.requestsPerAttempt, ONBOARDING_LIMITS.requestsPerAttempt) ||
          !within(model.timeoutSeconds, ONBOARDING_LIMITS.timeoutSeconds)) throw new Error('invalid_onboarding_approval');

      const byName = (left: string, right: string) => left.localeCompare(right);
      const policy = { repository: checkout, revision: proposal.revision, editable: [...approval.editable].sort(byName), tests: [...approval.tests].sort(byName),
        install: approval.install, loopback: approval.loopback, testTimeoutSeconds: approval.testTimeoutSeconds,
        model: { attemptsPerRole: model.attemptsPerRole, requestsPerAttempt: model.requestsPerAttempt, timeoutSeconds: model.timeoutSeconds } };
      const file = join(directory, `${proposal.policyId}.policy.json`);
      writePrivate(file, policy);
      // The registration path re-validates the policy, the checkout root, the commit and the GitHub origin.
      const repository = await options.queue.register(name, file);
      writePrivate(registryFile, { ...readRegistry(), [proposal.policyId]: { file, repository: name } });
      let discovery: { open: number } | { error: string };
      try {
        const [result] = await options.queue.discover(name);
        discovery = result?.error ? { error: result.error } : { open: result?.open ?? 0 };
      } catch (error) { discovery = { error: error instanceof Error ? error.message : 'discovery_failed' }; }
      return { repository, policyId: proposal.policyId, revision: proposal.revision, discovery };
    },
    /** Fetches PR heads for managed repositories so discovered revisions are available locally. Errors are reported, not thrown. */
    refresh(names: Iterable<string>) {
      const failed: string[] = [];
      for (const name of names) {
        const checkout = checkoutFor(name);
        if (!existsSync(checkout)) continue;
        try { source.fetch(checkout); } catch { failed.push(name); }
      }
      return failed;
    },
  };
}

export type Onboarding = ReturnType<typeof createOnboarding>;

/**
 * Committed package.json and package-lock.json files of a managed checkout at its inspected revision, for
 * preparing the offline npm cache. Read from Git objects; nothing in the repository is executed.
 */
export function dependencyManifests(checkout: string) {
  const git = (args: string[]) => run(args, { cwd: checkout, failure: 'revision_unavailable' });
  const revision = git(['rev-parse', '--verify', '--end-of-options', 'refs/remotes/origin/HEAD-commit^{commit}']).toString().trim();
  const files = git(['ls-tree', '-rz', '--full-tree', '--name-only', revision]).toString().split('\0')
    .filter((path) => /(^|\/)package(-lock)?\.json$/.test(path) && !path.split('/').includes('node_modules') && safePath(path));
  if (!files.includes('package-lock.json')) throw new Error('lockfile_missing');
  return { revision, files: files.map((path) => ({ path, contents: git(['show', '--end-of-options', `${revision}:${path}`]) })) };
}

export const managedCheckout = (managed: string, name: string) => join(managed, parseRepositoryInput(name).replace('/', '--'));
