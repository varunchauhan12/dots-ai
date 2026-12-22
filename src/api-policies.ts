/**
 * Read-only readiness of operator-approved repository policies (the TYWIN_API_POLICIES registry).
 * The browser can only list registry aliases; it can never supply a path. Each check uses the same
 * validators the queue uses at registration and run time, and reports machine-readable codes only.
 */
import { dirname, join } from 'node:path';
import { authorize, committedFile, githubOrigin } from './external-git.ts';
import { parsePolicy } from './external-policy.ts';
import type { Policy } from './external-policy.ts';
import type { Repository } from './queue-contract.ts';
import { readJson } from './recovery.ts';

export type ReadinessCheck = 'policy' | 'checkout' | 'origin' | 'tests' | 'lockfile';
export interface PolicyReadiness {
  policyId: string;
  /** Origin repository of the checkout, when readable. Registration must use this name. */
  repository: string | null;
  ready: boolean;
  /** Present when this policy's repository is already registered. */
  registered: { id: number; enabled: boolean } | null;
  checks: { check: ReadinessCheck; ok: boolean; code: string | null }[];
  policy: Pick<Policy, 'editable' | 'tests' | 'install' | 'loopback' | 'model' | 'testTimeoutSeconds'> & { checkout: string; revision: string; commit: string | null; sonar: boolean } | null;
}

const code = (error: unknown, fallback: string) => error instanceof Error && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(error.message) ? error.message : fallback;

export function policyReadiness(root: string, policies: ReadonlyMap<string, string>, repositories: readonly Repository[]): PolicyReadiness[] {
  const state = join(root, '.tywin');
  return [...policies.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([policyId, file]) => {
    const checks: PolicyReadiness['checks'] = [];
    const fail = (check: ReadinessCheck, error: string) => { checks.push({ check, ok: false, code: error }); };
    const pass = (check: ReadinessCheck) => { checks.push({ check, ok: true, code: null }); };
    const result = (repository: string | null, policy: PolicyReadiness['policy']): PolicyReadiness => {
      const registered = repository ? repositories.find((item) => item.name === repository) : undefined;
      return { policyId, repository, policy, checks, ready: checks.every((item) => item.ok),
        registered: registered ? { id: registered.id, enabled: registered.enabled } : null };
    };
    let parsed: Policy;
    try { parsed = parsePolicy(readJson<unknown>(file), dirname(file)); pass('policy'); }
    catch (error) {
      fail('policy', (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'policy_file_missing' : code(error, 'invalid_external_policy'));
      return result(null, null);
    }
    let target: ReturnType<typeof authorize>;
    const summary = (commit: string | null, checkout = parsed.repository) => ({ editable: parsed.editable, tests: parsed.tests, install: parsed.install,
      loopback: parsed.loopback, model: parsed.model, testTimeoutSeconds: parsed.testTimeoutSeconds, checkout, revision: parsed.revision, commit, sonar: !!parsed.sonar });
    try { target = authorize(parsed, state); pass('checkout'); }
    catch (error) {
      const failure = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'checkout_not_found' : code(error, 'checkout_unavailable');
      fail('checkout', failure);
      return result(null, summary(null));
    }
    let repository: string | null = null;
    try { repository = githubOrigin(target.repository); pass('origin'); }
    catch (error) { fail('origin', code(error, 'unsupported_github_origin')); }
    const manifest = committedFile(target, 'package.json');
    let scripts: Record<string, unknown> = {};
    try { scripts = (JSON.parse(manifest ?? 'null') as { scripts?: Record<string, unknown> } | null)?.scripts ?? {}; } catch { /* reported below */ }
    if (manifest === null) fail('tests', 'package_json_missing');
    else if (!parsed.tests.every((name) => typeof scripts[name] === 'string')) fail('tests', 'test_script_missing');
    else pass('tests');
    if (parsed.install) {
      if (committedFile(target, 'package-lock.json') === null) fail('lockfile', 'lockfile_missing'); else pass('lockfile');
    }
    return result(repository, summary(target.commit, target.repository));
  });
}
