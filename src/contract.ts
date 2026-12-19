import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const project = join(import.meta.dirname, '..');

export function runContract(sample: string) {
  const child = spawnSync(process.execPath, [
    join(project, 'node_modules/vitest/vitest.mjs'), 'run', '--root', sample,
    '--config', join(project, 'contract.vitest.config.ts'), '--reporter=json',
  ], { encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024, env: { ...process.env, CI: 'true' } });
  const exitCode = child.status;
  try {
    const report = JSON.parse(child.stdout);
    const assertion = report.testResults?.[0]?.assertionResults?.[0];
    if (!child.error && report.numTotalTests === 1 && assertion?.fullName === 'frontend reads the backend users API') {
      if (exitCode === 0 && assertion.status === 'passed' && report.success === true) {
        return { status: 'passed', exitCode } as const;
      }
      if (exitCode === 1 && assertion.status === 'failed' && report.success === false) {
        const mismatch = assertion.failureMessages?.some((message: string) =>
          message.startsWith('AssertionError: Users API returned HTTP 404:'));
        return { status: mismatch ? 'http_404' : 'contract_failed', exitCode } as const;
      }
    }
  } catch {
    // Missing or unparseable reports are not contract failures or passes.
  }
  return { status: 'test_runner_failed', exitCode } as const;
}
