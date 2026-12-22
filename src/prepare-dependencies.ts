/**
 * Operator command: fill the npm cache for an onboarded repository so sandboxed runs can `npm ci --offline`.
 *
 *   npm run prepare-dependencies -- owner/repo
 *
 * Copies only the committed package manifests into a temporary directory and runs `npm ci --ignore-scripts`
 * there, so no lifecycle script or repository code runs. Packages are fetched from the npm registry recorded
 * in the lockfile (onboarding refuses other sources). The temporary install is deleted afterwards.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { dependencyManifests, managedCheckout } from './onboarding.ts';

export function prepareDependencies(name: string, managed: string) {
  // Use the npm installed alongside the trusted running Node, never a command resolved through PATH.
  const node = realpathSync(process.execPath);
  let npm: string;
  try { npm = realpathSync(join(dirname(node), 'npm')); }
  catch { throw new Error('npm_not_found_next_to_node'); }
  const work = mkdtempSync(join(tmpdir(), 'tywin-deps-'));
  try {
    const { revision, files } = dependencyManifests(managedCheckout(managed, name));
    for (const file of files) {
      mkdirSync(dirname(join(work, file.path)), { recursive: true });
      writeFileSync(join(work, file.path), file.contents);
    }
    console.log(`Preparing the npm cache for ${name} at ${revision.slice(0, 12)} (${files.length} manifest files, scripts disabled)…`);
    const result = spawnSync(node, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: work, stdio: 'inherit', env: {
      PATH: '/usr/bin:/bin', HOME: homedir(), npm_config_registry: 'https://registry.npmjs.org/',
      npm_config_userconfig: '/dev/null', npm_config_globalconfig: '/dev/null', npm_config_cache: join(homedir(), '.npm'),
      npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
    } });
    if (result.status !== 0) throw new Error('dependency_preparation_failed');
    console.log('Done. Re-inspect the repository in the console to confirm every dependency is cached.');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  const [name, ...extra] = process.argv.slice(2);
  if (!name || extra.length) {
    console.error('Usage: npm run prepare-dependencies -- <owner/repo | https://github.com/owner/repo>');
    process.exitCode = 2;
  } else {
    const root = resolve(process.env.TYWIN_STATE_ROOT ?? process.cwd());
    const managed = resolve(process.env.TYWIN_MANAGED_REPOSITORIES || join(root, 'tywin-repositories'));
    try { prepareDependencies(name, managed); }
    catch (error) {
      console.error(`Tywin: ${error instanceof Error ? error.message : 'dependency_preparation_failed'}`);
      process.exitCode = 1;
    }
  }
}
