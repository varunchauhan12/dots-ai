import { resolve } from 'node:path';
import { sonarProject } from './sonar-contract.ts';
import type { SonarProject } from './sonar-contract.ts';

export type Policy = {
  repository: string;
  revision: string;
  editable: string[];
  tests: string[];
  install: boolean;
  loopback: boolean;
  model?: ModelLimits;
  testTimeoutSeconds?: number;
  sonar?: SonarProject;
};

export type ModelLimits = { attemptsPerRole: number; requestsPerAttempt: number; timeoutSeconds: number };
export const defaultModelLimits: ModelLimits = { attemptsPerRole: 2, requestsPerAttempt: 2, timeoutSeconds: 90 };

function parseLimits(value: unknown): ModelLimits {
  if (value === undefined) return defaultModelLimits;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_model_limits');
  const max = { attemptsPerRole: 3, requestsPerAttempt: 5, timeoutSeconds: 120 };
  const overrides = Object.entries(value);
  for (const [key, limit] of overrides) {
    if (!Object.hasOwn(max, key) || !Number.isSafeInteger(limit) || limit < 1 || limit > max[key as keyof ModelLimits]) {
      throw new Error('invalid_model_limits');
    }
  }
  return { ...defaultModelLimits, ...Object.fromEntries(overrides) };
}

export function safePath(path: string) {
  return path.length <= 240 && path.split('/').every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part));
}

export function parsePolicy(value: unknown, directory: string): Policy {
  if (!value || typeof value !== 'object') throw new Error('invalid_external_policy');
  const p = value as Partial<Policy>;
  if (Object.keys(p).some((key) => !['repository', 'revision', 'editable', 'tests', 'install', 'loopback', 'model', 'testTimeoutSeconds', 'sonar'].includes(key)) ||
    typeof p.repository !== 'string' || !p.repository.trim() ||
    typeof p.revision !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9/_-]*(?:\.[a-zA-Z0-9/_-]+)*$/.test(p.revision) ||
    !Array.isArray(p.editable) || !p.editable.length || !p.editable.every((path) => typeof path === 'string' && safePath(path.replace(/\/$/, ''))) ||
    !Array.isArray(p.tests) || !p.tests.length || p.tests.length > 8 || new Set(p.tests).size !== p.tests.length ||
    !p.tests.every((name) => typeof name === 'string' && /^test(?::[a-zA-Z0-9_-]+)?$/.test(name)) ||
    typeof p.install !== 'boolean' || typeof p.loopback !== 'boolean') throw new Error('invalid_external_policy');
  const testTimeoutSeconds = p.testTimeoutSeconds ?? 90;
  if (!Number.isSafeInteger(testTimeoutSeconds) || testTimeoutSeconds < 1 || testTimeoutSeconds > 600) throw new Error('invalid_test_timeout');
  return { repository: resolve(directory, p.repository), revision: p.revision, editable: p.editable,
    tests: p.tests, install: p.install, loopback: p.loopback, model: parseLimits(p.model), testTimeoutSeconds, ...(p.sonar === undefined ? {} : { sonar: sonarProject(p.sonar) }) };
}

export function editablePath(policy: Policy, path: string) {
  return safePath(path) && /\.(?:[cm]?[jt]sx?|css)$/.test(path) &&
    !/(^|[/.])(?:tests?|specs?|__tests__|__mocks__|fixtures?|snapshots?|e2e|config|setup|scripts|node_modules|coverage|dist|build)(?=[/._-]|$)/i.test(path) &&
    policy.editable.some((scope) => scope.endsWith('/') ? path.startsWith(scope) : path === scope);
}

export type Edit = { path: string; before: string; after: string };

export function parseEdits(value: unknown): Edit[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) throw new Error('invalid_proposal');
  return value.map((edit) => {
    if (!edit || Object.keys(edit).length !== 3 || typeof edit.path !== 'string' || !safePath(edit.path) ||
      typeof edit.before !== 'string' || !edit.before || typeof edit.after !== 'string' || edit.before === edit.after ||
      edit.before.includes('\0') || edit.after.includes('\0') || edit.before.length + edit.after.length > 20_000) throw new Error('invalid_proposal');
    return { path: edit.path, before: edit.before, after: edit.after };
  });
}
