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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { dependencyManifests, managedCheckout } from './onboarding.ts';

const [name, ...extra] = process.argv.slice(2);
if (!name || extra.length) {
  console.error('Usage: npm run prepare-dependencies -- <owner/repo | https://github.com/owner/repo>');
  process.exit(2);
}
const root = resolve(process.env.TYWIN_STATE_ROOT ?? process.cwd());
const managed = resolve(process.env.TYWIN_MANAGED_REPOSITORIES || join(root, 'tywin-repositories'));
const work = mkdtempSync(join(tmpdir(), 'tywin-deps-'));
try {
  const { revision, files } = dependencyManifests(managedCheckout(managed, name));
  for (const file of files) {
    mkdirSync(dirname(join(work, file.path)), { recursive: true });
    writeFileSync(join(work, file.path), file.contents);
  }
  console.log(`Preparing the npm cache for ${name} at ${revision.slice(0, 12)} (${files.length} manifest files, scripts disabled)…`);
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, npm_config_registry: 'https://registry.npmjs.org/',
    npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
  const result = spawnSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: work, env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('dependency_preparation_failed');
  console.log('Done. Re-inspect the repository in the console to confirm every dependency is cached.');
} catch (error) {
  console.error(`Tywin: ${error instanceof Error ? error.message : 'dependency_preparation_failed'}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
