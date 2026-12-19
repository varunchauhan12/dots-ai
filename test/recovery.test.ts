import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SqliteOmegaDurableTaskJournalStore } from '@future-agi/omega-core';
import { afterEach, expect, test } from 'vitest';
import type { SavedCheckpoint } from '../src/recovery.ts';

const project = join(import.meta.dirname, '..');
const childScript = join(import.meta.dirname, 'recovery-child.ts');
const cli = join(project, 'src', 'main.ts');
const broken = "export const usersPath = '/api/users';\n";
const fixed = 'export const usersPath = "/api/v1/users";\n';
const roots: string[] = [];

function fixture() {
  const state = join(project, '.tywin');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(state, 'crash-test-'));
  roots.push(root);
  const sample = join(root, 'sample');
  mkdirSync(sample);
  for (const file of ['backend.ts', 'frontend.ts', 'users.contract.ts']) {
    copyFileSync(join(project, 'sample', file), join(sample, file));
  }
  const target = join(sample, 'users-path.ts');
  writeFileSync(target, broken);
  return { root, target };
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function node(root: string, ...args: string[]) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 10_000 });
  expect(result.error).toBeUndefined();
  expect(result.stderr).not.toContain('OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT');
  return result;
}

function readCheckpoint(runDir: string): SavedCheckpoint {
  return JSON.parse(readFileSync(join(runDir, 'checkpoint.json'), 'utf8'));
}

function count(root: string, runDir: string, kind: string) {
  const events = readFileSync(join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(readFileSync(join(root, 'worker.calls'), 'utf8').trim().split('\n')).toHaveLength(1);
  return events.filter((event) => event.kind === kind).length;
}

async function crash(root: string, boundary: string, checkLock = false) {
  const child = fork(childScript, [boundary], { cwd: root, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stderr = '';
  child.stderr!.on('data', (data) => { stderr += data; });
  const closed = once(child, 'close');
  try {
    const [{ runId }] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(8_000) }),
      closed.then(() => { throw new Error(`Child exited before ${boundary}: ${stderr}`); }),
    ]);
    if (checkLock) {
      const concurrent = node(root, cli, 'resume', runId);
      expect(concurrent.status).toBe(1);
      expect(concurrent.stderr).toContain('maintenance_in_progress');
    }
    expect(child.kill('SIGKILL')).toBe(true);
    expect(await closed).toEqual([null, 'SIGKILL']);
    expect(stderr).not.toContain('OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT');
    return { runId: runId as string, runDir: join(root, '.tywin', runId) };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

async function journalEntries(runDir: string, stage: string) {
  const journal = await SqliteOmegaDurableTaskJournalStore.open(join(runDir, 'tool-journal.sqlite'));
  try {
    return (await journal.list()).filter((entry) => entry.metadata?.workflowNodeId === stage);
  } finally {
    journal.close();
  }
}

test.each(['checkpoint', 'journal'])('restores a completed repair across SIGKILL at the %s boundary', async (boundary) => {
  const { root, target } = fixture();
  const { runId, runDir } = await crash(root, boundary, boundary === 'checkpoint');
  const original = readCheckpoint(runDir);
  expect(original.checkpoint.nextNodeIds).toEqual([boundary === 'checkpoint' ? 'validate' : 'repair']);
  expect(await journalEntries(runDir, 'repair')).toMatchObject([{ status: 'succeeded', result: { usersPath: '/api/v1/users' } }]);
  expect(readFileSync(target, 'utf8')).toBe(broken);

  const resumed = node(root, cli, 'resume', runId);
  expect(resumed.status, resumed.stderr).toBe(0);
  expect(JSON.parse(resumed.stdout)).toMatchObject({ runId, originalWorkflowRunId: original.workflowRunId, outcome: 'repaired' });
  const terminal = readCheckpoint(runDir);
  expect(terminal).toMatchObject({ runId, checkpoint: { phase: 'finished' } });
  expect(terminal.workflowRunId).not.toBe(original.workflowRunId);
  expect(readFileSync(target, 'utf8')).toBe(fixed);
  expect(count(root, runDir, 'tirion.started')).toBe(1);
  expect(count(root, runDir, 'promotion.applied')).toBe(1);
}, 15_000);

test('reconciles a crash after rename without rerunning Vitest or replacing the file twice', async () => {
  const { root, target } = fixture();
  const { runId, runDir } = await crash(root, 'rename');
  expect(readCheckpoint(runDir).checkpoint.nextNodeIds).toEqual(['validate']);
  expect(await journalEntries(runDir, 'validate')).toMatchObject([{ status: 'started' }]);
  const promoted = statSync(target, { bigint: true });
  expect(readFileSync(target, 'utf8')).toBe(fixed);
  const resumed = node(root, cli, 'resume', runId);
  expect(resumed.status, resumed.stderr).toBe(0);
  const repeated = node(root, cli, 'resume', runId);
  expect(repeated.status, repeated.stderr).toBe(0);
  expect(JSON.parse(repeated.stdout)).toEqual(JSON.parse(resumed.stdout));
  expect(statSync(target, { bigint: true })).toMatchObject({ ino: promoted.ino, mtimeNs: promoted.mtimeNs });
  expect(count(root, runDir, 'contract.candidate')).toBe(1);
  expect(count(root, runDir, 'promotion.reconciled')).toBe(1);
}, 15_000);

test('does not relaunch an indeterminate in-flight repair', async () => {
  const { root, target } = fixture();
  const { runId, runDir } = await crash(root, 'in-flight');
  expect(await journalEntries(runDir, 'repair')).toMatchObject([{ status: 'started' }]);
  const resumed = node(root, cli, 'resume', runId);
  expect(resumed.status, resumed.stderr).toBe(1);
  expect(JSON.parse(resumed.stdout)).toMatchObject({ runId, outcome: 'repair_indeterminate' });
  expect(readFileSync(target, 'utf8')).toBe(broken);
  expect(count(root, runDir, 'tirion.started')).toBe(1);
}, 15_000);

test('preserves terminal repair failure and does not retry it on resume', async () => {
  const { root, target } = fixture();
  const failed = node(root, childScript, 'worker-failed');
  expect(failed.status, failed.stderr).toBe(1);
  const result = JSON.parse(failed.stdout);
  expect(result).toMatchObject({ status: 'failed', outcome: 'tirion_auth_unavailable' });
  expect(await journalEntries(result.runDir, 'repair')).toMatchObject([{ status: 'failed' }]);
  const resumed = node(root, cli, 'resume', result.runId);
  expect(resumed.status, resumed.stderr).toBe(1);
  expect(JSON.parse(resumed.stdout)).toEqual(result);
  expect(readFileSync(target, 'utf8')).toBe(broken);
  expect(count(root, result.runDir, 'tirion.started')).toBe(1);
  expect(count(root, result.runDir, 'contract.candidate')).toBe(0);
}, 15_000);
