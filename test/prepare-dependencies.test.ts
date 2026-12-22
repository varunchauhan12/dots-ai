import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { prepareDependencies } from '../src/prepare-dependencies.ts';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
vi.mock('../src/onboarding.ts', () => ({
  managedCheckout: () => '/fixture/checkout',
  dependencyManifests: () => ({ revision: 'a'.repeat(40), files: [
    { path: 'package.json', contents: '{"name":"fixture"}' },
    { path: 'packages/ui/package.json', contents: '{"name":"fixture-ui"}' },
  ] }),
}));
afterEach(() => vi.restoreAllMocks());

test.each([0, 1])('uses the running Node installation and cleans up after npm exit %s', (status) => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const node = realpathSync(process.execPath);
  let directory = '';
  vi.mocked(spawnSync).mockImplementationOnce((command, args, options) => {
    directory = String(options?.cwd);
    expect(command).toBe(node);
    expect(isAbsolute(String(args?.[0]))).toBe(true);
    expect(args).toEqual([realpathSync(join(dirname(node), 'npm')), 'ci', '--ignore-scripts', '--no-audit', '--no-fund']);
    expect(options?.env).toMatchObject({ PATH: '/usr/bin:/bin', npm_config_ignore_scripts: 'true',
      npm_config_userconfig: '/dev/null', npm_config_globalconfig: '/dev/null' });
    expect(options?.env?.GH_TOKEN).toBeUndefined();
    expect(JSON.parse(readFileSync(join(directory, 'packages/ui/package.json'), 'utf8'))).toEqual({ name: 'fixture-ui' });
    return { status, pid: 1, signal: null, output: [], stdout: '', stderr: '' };
  });
  const prepare = () => prepareDependencies('fixture/repo', '/fixture/managed');
  if (status) expect(prepare).toThrow('dependency_preparation_failed');
  else expect(prepare).not.toThrow();
  expect(directory).not.toBe('');
  expect(existsSync(directory)).toBe(false);
});
