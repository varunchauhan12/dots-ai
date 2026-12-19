import { afterEach, expect, test, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runMaintenance } from '../src/workflow.ts';
import { parseProposal } from '../src/tirion.ts';
import type { Worker } from '../src/tirion.ts';

const project = join(import.meta.dirname, '..');
const fixtures: string[] = [];
const corrected = '/api/v1/users';
const brokenSource = "export const usersPath = '/api/users';\n";

function fixture(route = brokenSource) {
  const state = join(project, '.tywin');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(state, 'test-'));
  fixtures.push(root);
  const sample = join(root, 'sample');
  mkdirSync(sample);
  for (const file of ['backend.ts', 'frontend.ts', 'users.contract.ts']) {
    copyFileSync(join(project, 'sample', file), join(sample, file));
  }
  const target = join(sample, 'users-path.ts');
  writeFileSync(target, route);
  writeFileSync(join(root, 'outside.txt'), 'do not change');
  return { root, sample, target };
}

afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

function readEvents(runDir: string) {
  return readFileSync(join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

test('promotes a scoped proposal only after the real contract passes and records Omega checkpoints', async () => {
  const { root, sample, target } = fixture();
  const names = ['backend.ts', 'frontend.ts', 'users.contract.ts'];
  const protectedFiles = names.map((name) => readFileSync(join(sample, name), 'utf8'));
  const propose = vi.fn<Worker>(async () => ({ status: 'proposed', usersPath: corrected }));
  const result = await runMaintenance(root, propose);
  expect(result).toMatchObject({ status: 'succeeded', outcome: 'repaired' });
  expect(propose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ route: brokenSource }));
  expect(readFileSync(target, 'utf8')).toContain(corrected);
  expect(names.map((name) => readFileSync(join(sample, name), 'utf8'))).toEqual(protectedFiles);
  expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('do not change');
  const events = readEvents(result.runDir);
  expect(events.every(({ timestamp }) => Number.isFinite(Date.parse(timestamp)))).toBe(true);
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'contract.baseline', status: 'http_404', exitCode: 1 }),
    expect.objectContaining({ kind: 'contract.candidate', status: 'passed', exitCode: 0 }),
  ]));
  const latest = JSON.parse(readFileSync(join(result.runDir, 'checkpoint.json'), 'utf8'));
  expect(latest.checkpoint).toMatchObject({ phase: 'finished', completedNodeIds: expect.arrayContaining(['detect', 'repair', 'validate']) });
  const history = readFileSync(join(result.runDir, 'checkpoints.jsonl'), 'utf8').trim().split('\n');
  expect(history.length).toBeGreaterThan(1);
  expect(JSON.parse(history.at(-1)!)).toEqual(latest);
});

test('rejects a plausible but incorrect route without changing the original', async () => {
  const { root, target } = fixture();
  const propose = vi.fn<Worker>(async () => ({ status: 'proposed', usersPath: '/api/v2/users' }));
  const result = await runMaintenance(root, propose);
  expect(result).toMatchObject({ status: 'failed', outcome: 'validation_http_404' });
  expect(readFileSync(target, 'utf8')).toBe(brokenSource);
  expect(propose).toHaveBeenCalledTimes(1);
});

test('records a worker failure without retrying or validating a nonexistent repair', async () => {
  const { root, target } = fixture();
  const propose = vi.fn<Worker>(async () => ({ status: 'auth_unavailable', exitCode: 1 }));
  const result = await runMaintenance(root, propose);
  expect(result).toMatchObject({ status: 'failed', outcome: 'tirion_auth_unavailable' });
  expect(propose).toHaveBeenCalledTimes(1);
  expect(readFileSync(target, 'utf8')).toBe(brokenSource);
  const events = readEvents(result.runDir);
  expect(events).toContainEqual(expect.objectContaining({ kind: 'tirion.finished', status: 'auth_unavailable', exitCode: 1 }));
  expect(events).not.toContainEqual(expect.objectContaining({ kind: 'contract.candidate' }));
});

test('does not invoke Tirion when the contract already passes', async () => {
  const { root } = fixture(`export const usersPath = '${corrected}';\n`);
  const propose = vi.fn<Worker>();
  expect(await runMaintenance(root, propose)).toMatchObject({ status: 'succeeded', outcome: 'already_passing' });
  expect(propose).not.toHaveBeenCalled();
});

test('does not invoke Tirion if the contract test cannot run', async () => {
  const { root, sample } = fixture();
  writeFileSync(join(sample, 'users.contract.ts'), 'throw new Error("suite setup failed");');
  const propose = vi.fn<Worker>();
  expect(await runMaintenance(root, propose)).toMatchObject({ status: 'failed', outcome: 'test_runner_failed' });
  expect(propose).not.toHaveBeenCalled();
});

test.each(['not json', '{"structured_output":null}', '{"structured_output":{"usersPath":"../../users"}}',
  '{"structured_output":{"usersPath":"/api/v1/users","file":"other.ts"}}'])('rejects malformed or out-of-scope worker output: %s', (output) => {
  expect(parseProposal(output)).toEqual({ status: 'invalid_output' });
});

test('accepts the structured result envelope from the CLI', () => {
  expect(parseProposal(JSON.stringify({ structured_output: { usersPath: corrected } }))).toEqual({ status: 'proposed', usersPath: corrected });
});
