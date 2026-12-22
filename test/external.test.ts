import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { repairRepository } from '../src/external.ts';
import type { Launch } from '../src/external-tests.ts';
import { approval, correct, diagnosis, fixtureSpecialist, launch } from './external-child.ts';
import type { Specialist } from '../src/external-worker.ts';
import { missingSonar } from '../src/sonar-contract.ts';
import { shiftStorage } from '../src/shift-state.ts';
import { writeBrief } from '../src/shift-brief.ts';
import type { Job } from '../src/queue-contract.ts';

const project = join(import.meta.dirname, '..');
const roots: string[] = [];
const file = 'src/value.ts';
function git(cwd: string, ...args: string[]) {
  const run = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd, encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

function fixture() {
  const state = join(project, '.tywin');
  mkdirSync(state, { recursive: true });
  const root = mkdtempSync(join(state, 'external-test-'));
  roots.push(root);
  const repository = join(root, 'repo');
  const owner = join(root, 'owner');
  mkdirSync(repository);
  mkdirSync(owner);
  mkdirSync(join(repository, 'src'));
  writeFileSync(join(repository, file), 'export const width = 2;\n');
  writeFileSync(join(repository, 'src/value.test.ts'), "import { expect, test } from 'vitest';\nimport { width } from './value.ts';\ntest('width is three units', () => expect(width).toBe(3));\n");
  writeFileSync(join(repository, 'package.json'), JSON.stringify({ private: true, type: 'module', scripts: { test: 'vitest run' } }));
  writeFileSync(join(repository, 'vitest.config.ts'), "export default { test: { include: ['src/value.test.ts'] } };\n");
  git(repository, 'init', '-b', 'demo');
  git(repository, 'add', '--all');
  git(repository, 'commit', '-m', 'Fixture regression');
  const policyFile = join(owner, 'policy.json');
  const policy = { repository: '../repo', revision: 'demo', editable: ['src/'], tests: ['test'], install: false, loopback: false };
  writeFileSync(policyFile, JSON.stringify(policy));
  return { root, repository, owner, policyFile, policy };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test.each(['current', 'stale', 'unavailable'] as const)('keeps %s Sonar evidence separate from candidate verification', async (status) => {
  const { owner, policyFile, policy, repository } = fixture();
  const commit = git(repository, 'rev-parse', 'HEAD');
  const project = { projectKey: 'fixture_app', branch: 'demo' };
  writeFileSync(policyFile, JSON.stringify({ ...policy, sonar: project }));
  const baseline = { ...missingSonar(project, commit), status, analyzedRevision: status === 'current' ? commit : status === 'stale' ? 'a'.repeat(40) : null,
    ...(status === 'current' ? { findingsStatus: 'available' as const, findings: [{ path: 'src/value.ts', rule: 'typescript:S123', line: 1, message: 'Fixture finding' }] } : {}) };
  const sonar = vi.fn(async () => {
    if (status === 'unavailable') throw new Error('private transport failure');
    return baseline;
  });
  const specialist = vi.fn<Specialist>(async ({ role, context }) => {
    expect(JSON.parse(context).sonar).toEqual(status === 'current' ? baseline : undefined);
    return role === 'investigator' ? diagnosis : role === 'repair_engineer' ? { edits: [correct] } : approval;
  });
  const result = await repairRepository(owner, { policyFile }, { launch, specialist, sonar });
  expect(sonar).toHaveBeenCalledExactlyOnceWith(project, commit, undefined);
  expect(specialist.mock.calls.map(([call]) => call.role)).toEqual(['investigator', 'repair_engineer', 'reviewer']);
  expect(result).toMatchObject({ outcome: 'repair_validated', sonar: { baseline, candidate: 'not_analyzed', testVerified: true, qualityGateVerified: false } });
  expect(readFileSync(join(result.runDir, 'events.jsonl'), 'utf8')).toContain('sonar.baseline.recorded');
  expect(JSON.parse(readFileSync(join(result.runDir, 'handoff-reviewer.json'), 'utf8')).sonar).toEqual(status === 'current' ? baseline : undefined);
  const storage = shiftStorage(owner);
  const state = storage.create({ repositories: ['fixture/app'], durationSeconds: 1, discoverySeconds: 1, jobTimeoutSeconds: 1,
    maxJobs: 1, maxRetries: 0, maxModelRequests: 0 }, 0);
  const job: Job = { id: 1, repository: 'fixture/app', repositoryId: 1, number: 1, title: 'Fixture', baseSha: commit, headSha: commit,
    headRepositoryId: 1, status: 'repaired', current: true, runId: result.runId, outcome: result.outcome, updatedAt: new Date(0).toISOString() };
  state.jobs.push({ job, attempts: 1, settled: true });
  expect(writeBrief(owner, storage, state).repositories[0].processed[0].sonar).toEqual(result.sonar);
  expect(readFileSync(join(storage.path(state.id), 'brief.md'), 'utf8')).toContain(`SonarQube baseline: ${status}`);
  expect(readFileSync(join(storage.path(state.id), 'brief.md'), 'utf8')).toContain('Candidate: not analyzed');
});

test('tests the authorized commit and returns an applicable diff without touching the checkout', async () => {
  const { owner, repository, policyFile } = fixture();
  const commit = git(repository, 'rev-parse', 'HEAD');
  writeFileSync(join(repository, file), 'export const width = 99;\n');
  const worker = vi.fn(async ({ root, context }: { root: string; context: string }) => {
    expect(root).not.toBe(repository);
    expect(context).toContain('width is three units');
    expect(context).toContain('width = 2');
    expect(context).not.toContain('width = 99');
    return [correct];
  });
  const result = await repairRepository(owner, { policyFile }, { launch, specialist: fixtureSpecialist(worker) });
  expect(result, readFileSync(join(result.runDir, 'baseline-tests.json'), 'utf8')).toMatchObject({ status: 'succeeded', outcome: 'repair_validated', commit, diff: 'repair.diff',
    baseline: [{ total: 1, failed: 1, exitCode: 1 }], validation: [{ total: 1, failed: 0, exitCode: 0 }] });
  const diff = join(result.runDir, 'repair.diff');
  expect(readFileSync(diff, 'utf8')).toContain(`diff --git a/${file} b/${file}`);
  expect(git(repository, 'rev-parse', 'HEAD')).toBe(commit);
  expect(readFileSync(join(repository, file), 'utf8')).toBe('export const width = 99;\n');
  expect(git(repository, 'status', '--porcelain')).toBe(`M ${file}`);
  // Test patch applicability against the pinned revision, not the dirty original checkout.
  const index = join(result.runDir, 'can-apply-index');
  for (const args of [['read-tree', commit], ['apply', '--cached', '--check', diff]]) {
    const run = spawnSync('git', args, { cwd: repository, env: { ...process.env, GIT_INDEX_FILE: index }, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
  }
  expect(worker).toHaveBeenCalledTimes(1);
}, 15_000);

test.each([
  ['src/value.test.ts', 'expect(width).toBe(3)', 'expect(width).toBe(2)', 'proposal_out_of_scope'],
  ['src/value.ts', 'width = 2', 'width = 4', 'validation_failed'],
])('rejects unsafe or failing edits to %s', async (path, before, after, outcome) => {
  const { owner, repository, policyFile } = fixture();
  const result = await repairRepository(owner, { policyFile }, { launch, specialist: fixtureSpecialist(async () => [{ path, before, after }]) });
  expect(result).toMatchObject({ status: 'failed', outcome, diff: null });
  expect(existsSync(join(result.runDir, 'repair.diff'))).toBe(false);
  expect(git(repository, 'status', '--porcelain')).toBe('');
}, 15_000);

test('refuses non-root authorization and never runs a worker for missing test evidence', async () => {
  const { repository, owner, policyFile, policy } = fixture();
  const worker = vi.fn(async () => [correct]);
  const unavailable = vi.fn<Launch>(async () => ({ exitCode: 1, output: 'test runner startup failure' }));
  writeFileSync(policyFile, JSON.stringify({ ...policy, repository: relative(dirname(policyFile), join(repository, 'src')) }));
  await expect(repairRepository(owner, { policyFile }, { launch: unavailable, specialist: fixtureSpecialist(worker) })).rejects.toThrow('authorization_must_name_git_root');
  expect(unavailable).not.toHaveBeenCalled();
  writeFileSync(policyFile, JSON.stringify(policy));
  const run = await repairRepository(owner, { policyFile }, { launch: unavailable, specialist: fixtureSpecialist(worker) });
  expect(run.outcome).toBe('test_results_unavailable');
  expect(worker).not.toHaveBeenCalled();
});

test('treats a denied test socket as an infrastructure failure, not a repair target', async () => {
  const { repository, owner, policyFile } = fixture();
  writeFileSync(join(repository, 'src/value.test.ts'), "import { test } from 'vitest'; test('requires a listener', () => { throw new Error('listen EPERM: denied socket'); });\n");
  git(repository, 'add', '--all');
  git(repository, 'commit', '-m', 'Exercise an unavailable listener');
  const worker = vi.fn(async () => [correct]);
  const result = await repairRepository(owner, { policyFile }, { launch, specialist: fixtureSpecialist(worker) });
  expect(result).toMatchObject({ outcome: 'test_results_unavailable', baseline: [{ failed: 1, status: 'unavailable' }], diff: null });
  expect(worker).not.toHaveBeenCalled();
});

test('hands persisted diagnosis and checked diff to separate specialists in order', async () => {
  const { owner, policyFile } = fixture();
  const specialist = vi.fn<Specialist>(async ({ role, context }) => {
    const input = JSON.parse(context);
    expect(input.repository.failures).toContain('width is three units');
    if (role === 'investigator') return diagnosis;
    expect(input.diagnosis).toEqual(diagnosis);
    if (role === 'repair_engineer') return { edits: [correct] };
    expect(input.patch).toContain('diff --git a/src/value.ts b/src/value.ts');
    expect(input.policy).toMatchObject({ editable: ['src/'], testsAndConfigurationProtected: true });
    return approval;
  });
  const result = await repairRepository(owner, { policyFile }, { launch, specialist });
  expect(result.outcome).toBe('repair_validated');
  expect(specialist.mock.calls.map(([input]) => input.role)).toEqual(['investigator', 'repair_engineer', 'reviewer']);
  expect(result.handoffs.map(({ role }) => role)).toEqual(['investigator', 'repair_engineer', 'reviewer']);
  for (const { role, artifact } of result.handoffs) {
    expect(JSON.parse(readFileSync(join(result.runDir, artifact), 'utf8'))).toMatchObject({ role, runId: result.runId, attempt: 1 });
  }
});

test('persists independent rejection, never executes candidate tests, and never publishes a diff', async () => {
  const { owner, policyFile } = fixture();
  const testLauncher = vi.fn(launch);
  const rejection = { verdict: 'reject', findings: ['The proposal changes unrelated behavior.'] };
  const specialist: Specialist = async ({ role }) => role === 'reviewer' ? rejection : role === 'investigator' ? diagnosis : { edits: [correct] };
  const result = await repairRepository(owner, { policyFile }, { launch: testLauncher, specialist });
  expect(result).toMatchObject({ status: 'failed', outcome: 'review_rejected', diff: null, validation: [] });
  expect(testLauncher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(join(result.runDir, 'handoff-reviewer.json'), 'utf8')).output).toEqual(rejection);
  expect(existsSync(join(result.runDir, 'repair.diff'))).toBe(false);
});

test('rejects a passing candidate that changes the original test inventory', async () => {
  const { repository, owner, policyFile } = fixture();
  writeFileSync(join(repository, 'src/value.test.ts'), [
    "import { expect, test } from 'vitest';",
    "import { width } from './value.ts';",
    "test('always runs', () => expect(width).toBeGreaterThan(0));",
    "test.skipIf(width === 3)('must not disappear', () => expect(width).toBe(3));",
  ].join('\n'));
  git(repository, 'add', '--all');
  git(repository, 'commit', '-m', 'Exercise the validation inventory gate');
  const result = await repairRepository(owner, { policyFile }, { launch, specialist: fixtureSpecialist(async () => [correct]) });
  expect(result).toMatchObject({ status: 'failed', outcome: 'test_inventory_changed', diff: null,
    baseline: [{ total: 2, failed: 1, pending: 0 }], validation: [{ total: 2, failed: 0, pending: 1 }] });
  expect(existsSync(join(result.runDir, 'repair.diff'))).toBe(false);
}, 15_000);

test('bounds malformed output retries and passes the configured request cap to the worker', async () => {
  const { owner, policyFile, policy } = fixture();
  writeFileSync(policyFile, JSON.stringify({ ...policy, model: { attemptsPerRole: 2, requestsPerAttempt: 1 } }));
  const specialist = vi.fn<Specialist>(async () => null);
  const result = await repairRepository(owner, { policyFile }, { launch, specialist });
  expect(result).toMatchObject({ outcome: 'investigator_invalid_output', diff: null, handoffs: [] });
  expect(specialist.mock.calls.map(([{ role, limits }]) => [role, limits.requestsPerAttempt])).toEqual([['investigator', 1], ['investigator', 1]]);
});

const childScript = join(import.meta.dirname, 'external-child.ts');

async function interrupt(owner: string, policyFile: string, boundary: string) {
  const child = fork(childScript, [boundary, policyFile], { cwd: owner, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const exited = once(child, 'close');
  let ready: { runId: string; original: string } | undefined;
  try {
    [ready] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(8_000) }), exited.then(() => [])]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    expect(await exited).toEqual([null, 'SIGKILL']);
  }
  expect(ready).toBeDefined();
  return ready!;
}

test('recovers after a checkpoint with the pinned commit and does not propose again', async () => {
  const { repository, owner, policyFile } = fixture();
  const { runId, original } = await interrupt(owner, policyFile, 'start');
  const commit = git(repository, 'rev-parse', 'HEAD');
  writeFileSync(join(repository, file), 'export const width = 4;\n');
  git(repository, 'add', '--all');
  git(repository, 'commit', '-m', 'Move branch after start');
  const resumed = spawnSync(process.execPath, [childScript, 'resume', runId], { cwd: owner, encoding: 'utf8', timeout: 10_000 });
  expect(resumed.status, resumed.stdout + resumed.stderr).toBe(0);
  const result = JSON.parse(resumed.stdout);
  expect(result).toMatchObject({ status: 'succeeded', runId, commit, originalWorkflowRunId: original });
  const events = readFileSync(join(result.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map((event) => JSON.parse(event));
  expect(events.filter((event) => event.kind === 'agent.attempt.started').map((event) => event.role)).toEqual(['investigator', 'repair_engineer', 'reviewer']);
  expect(readFileSync(join(repository, file), 'utf8')).toBe('export const width = 4;\n');
}, 15_000);

test('refuses to repeat an interrupted review with an indeterminate journal entry', async () => {
  const { owner, policyFile } = fixture();
  const { runId } = await interrupt(owner, policyFile, 'review-in-flight');
  const resumed = spawnSync(process.execPath, [childScript, 'resume-in-flight', runId], { cwd: owner, encoding: 'utf8', timeout: 10_000 });
  expect(resumed.status, resumed.stderr).toBe(1);
  const result = JSON.parse(resumed.stdout);
  expect(result).toMatchObject({ runId, status: 'failed', outcome: 'review_indeterminate', diff: null, validation: [] });
  expect(result.handoffs.map(({ role }: { role: string }) => role)).toEqual(['investigator', 'repair_engineer']);
  const events = readFileSync(join(result.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map((event) => JSON.parse(event));
  expect(events.filter((event) => event.kind === 'agent.attempt.started' && event.role === 'reviewer')).toHaveLength(1);
}, 15_000);
