import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { compareCodeUnits } from './compare.ts';
import { atomicJson, readJson } from './recovery.ts';
import type { Policy } from './external-policy.ts';

export type Command = { cwd: string; args: string[]; loopback: boolean; timeoutSeconds?: number; signal?: AbortSignal };
export type CommandResult = { exitCode: number | null; output: string; signal?: NodeJS.Signals | null };
export type Launch = (command: Command) => Promise<CommandResult>;
const reportName = '.tywin-vitest.json';

export const confinedLaunch: Launch = async ({ cwd, args, loopback, timeoutSeconds = 90, signal }) => {
  signal?.throwIfAborted();
  if (process.platform !== 'darwin') throw new Error('test_confinement_unavailable');
  const home = join(cwd, '.tywin-home');
  const tmp = join(home, 'tmp');
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const node = realpathSync(process.execPath);
  const bin = dirname(node);
  const npm = realpathSync(join(bin, 'npm'));
  const cache = join(homedir(), '.npm', '_cacache');
  const readRoots = [cwd, dirname(bin), dirname(npm), cache, '/System', '/usr/bin', '/usr/lib', '/usr/libexec',
    '/usr/share', '/bin', '/sbin', '/private/etc', '/private/var/db/dyld', '/private/var/db/timezone'];
  const installing = args[0] === 'ci';
  const writable = installing ? `(subpath ${JSON.stringify(cwd)})` :
    `(subpath ${JSON.stringify(home)}) (literal ${JSON.stringify(join(cwd, reportName))}) ` +
    `(subpath ${JSON.stringify(join(cwd, 'node_modules'))})`;
  // New macOS versions bootstrap dyld through the OS Cryptex. Import just Apple's loader rules.
  const loader = existsSync('/System/Library/Sandbox/Profiles/dyld-support.sb') ? '(import "dyld-support.sb")' : '';
  const profile = `(version 1)(deny default)${loader}
    (allow process-exec process-fork sysctl-read)
    (allow file-map-executable ${readRoots.filter((path) => path !== cache).map((root) => `(subpath ${JSON.stringify(root)})`).join(' ')})
    (allow process-info* signal (target self))
    (allow mach-lookup (global-name "com.apple.logd") (global-name "com.apple.system.logger"))
    (allow file-read-metadata)
    (allow file-read* ${readRoots.map((root) => `(subpath ${JSON.stringify(root)})`).join(' ')} (literal "/dev/null") (literal "/dev/urandom"))
    (allow file-write* ${writable} (literal "/dev/null"))
    ${loopback ? '(allow network-bind network-inbound (local tcp "localhost:*")) (allow network-outbound (remote tcp "localhost:*"))' : ''}`;
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, node, npm, ...args], {
      cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
        PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: tmp, CI: 'true',
        npm_config_cache: dirname(cache), npm_config_userconfig: join(home, 'user.npmrc'),
        npm_config_globalconfig: join(home, 'global.npmrc'),
        npm_config_update_notifier: 'false', npm_config_logs_max: '0',
      },
    });
    let output = '';
    const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-48_000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const terminate = () => {
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      }
    };
    const timer = setTimeout(terminate, timeoutSeconds * 1_000);
    signal?.addEventListener('abort', terminate, { once: true });
    child.on('error', (error) => collect(Buffer.from(error.message)));
    child.on('close', (exitCode, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', terminate);
      resolve({ exitCode, output, signal: exitSignal });
    });
  });
};

export type TestResult = { script: string; exitCode: number | null; total: number; failed: number; pending: number; inventory: string; failures: string[]; status: 'passed' | 'failed' | 'unavailable' };

export async function runSuite(policy: Policy, cwd: string, launch: Launch, artifact: string, verify: () => void) {
  const results: TestResult[] = [];
  const diagnostics: { command: string; exitCode: number | null; output: string }[] = [];
  const record = () => atomicJson(artifact, { results, diagnostics });
  const run = async (args: string[], loopback: boolean) => {
    const result = await launch({ cwd, args, loopback, timeoutSeconds: policy.testTimeoutSeconds });
    diagnostics.push({ command: `npm ${args.join(' ')}`, ...result });
    record();
    if (/sandbox-exec:|sandbox_apply:/.test(result.output)) throw new Error('test_confinement_unavailable');
    verify();
    return result;
  };
  if (policy.install) {
    if (!existsSync(join(cwd, 'package-lock.json'))) throw new Error('missing_npm_lockfile');
    const install = await run(['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], false);
    if (install.exitCode !== 0) throw new Error('dependency_install_failed');
  }
  const report = join(cwd, reportName);
  for (const script of policy.tests) {
    rmSync(report, { force: true });
    const { exitCode } = await run(['run', script, '--', '--reporter=json', `--outputFile=${reportName}`], policy.loopback);
    const result: TestResult = { script, exitCode, total: 0, failed: 0, pending: 0, inventory: '', failures: [], status: 'unavailable' };
    try {
      const stat = lstatSync(report);
      if (!stat.isFile() || stat.size > 4_000_000) throw new Error('invalid_test_report');
      const data = readJson<{ success: boolean; numTotalTests: number; numFailedTests: number; numPassedTests: number; numPendingTests: number; numTodoTests: number;
        testResults: { name: string; assertionResults: { fullName: string; status: string; failureMessages?: string[] }[] }[] }>(report);
      const failures = data.testResults.flatMap((suite) => suite.assertionResults).filter((test) => test.status === 'failed');
      if (data.numTotalTests === 0) diagnostics.push({ command: `${script} reporter`, exitCode, output: JSON.stringify(data).slice(0, 12_000) });
      const total = data.numTotalTests;
      const failed = data.numFailedTests;
      const pending = data.numPendingTests + data.numTodoTests;
      if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(pending) || pending < 0 ||
          data.numPassedTests + failed + pending !== total || failed !== failures.length) throw new Error('invalid_test_counts');
      result.total = total;
      result.failed = failed;
      result.pending = pending;
      const inventory = data.testResults.flatMap((suite) => suite.assertionResults.map((test) => [
        suite.name.split(cwd).join('<workspace>'), test.fullName, ['passed', 'failed'].includes(test.status) ? 'ran' : test.status,
      ])).map((row) => JSON.stringify(row)).sort(compareCodeUnits);
      if (inventory.length !== total) throw new Error('invalid_test_counts');
      result.inventory = createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
      result.failures = failures.slice(0, 10).map((test) => `${test.fullName}\n${test.failureMessages?.join('\n') ?? ''}`.split(cwd).join('<workspace>').slice(0, 3_200));
      if (exitCode === 0 && data.success && failed === 0 && data.numPassedTests > 0) result.status = 'passed';
      const deniedSocket = failures.some((test) => test.failureMessages?.some((message) => /\b(?:listen|bind|connect) (?:EPERM|EACCES)\b/.test(message)));
      if (exitCode === 1 && !data.success && failed > 0 && !deniedSocket) result.status = 'failed';
    } catch { /* A setup error is not proof of a broken test. */ }
    results.push(result);
    record();
  }
  return results;
}
