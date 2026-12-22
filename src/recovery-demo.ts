// Operator-only recorder for the reviewed Stockroom PR. Not imported by the scheduler, API or agents.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { repairRepository } from './external.ts';
import { githubClient } from './github.ts';
import { createQueue } from './queue.ts';
import type { Job } from './queue-contract.ts';
import { investigationBoundary } from './recovery-demo-boundary.ts';
import type { InvestigationBoundary } from './recovery-demo-boundary.ts';
import { readJson } from './recovery.ts';

const repository = 'varunchauhan12/stockroom';
const repositoryId = 1503362593;
const pr = 1;
const baseSha = '04228d9044e771b03c7bdcf4853c5d055b0f8b0f';
const headSha = 'a2aa7e1c44708f2b0a4253decd523998e6a764ad';
const model = { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 90 };
const checkout = resolve(import.meta.dirname, '..');
const parent = join(checkout, '.tywin');
const root = join(parent, 'recovery-demo-f55a582');
const path = (file: string) => join(root, file);
const writeOnce = (file: string, value: object) => writeFileSync(path(file), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
const writeReceipt = (file: string, record: object) => {
  writeOnce(file, record);
  console.log(JSON.stringify(record, null, 2));
};
const time = () => new Date().toISOString();
const exact = (job: Job) => job.repository === repository && job.repositoryId === repositoryId && job.headRepositoryId === repositoryId &&
  job.number === pr && job.baseSha === baseSha && job.headSha === headSha && job.current;

type Selection = { id: number; repository: string; pr: number; baseSha: string; headSha: string };
type Termination = { pid: number; checkpoint: InvestigationBoundary; exitCode: number | null; signal: NodeJS.Signals | null; operatorRequested: boolean };

function openDemoQueue(repair?: Parameters<typeof createQueue>[2]) {
  if (realpathSync(root) !== root) throw new Error('demo_root_must_not_be_a_symlink');
  return createQueue(root, githubClient(), repair);
}

async function prepare(source: string) {
  if (!source) throw new Error('stockroom_checkout_required');
  const localClone = realpathSync(source);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent) throw new Error('demo_parent_must_not_be_a_symlink');
  mkdirSync(root, { mode: 0o700 }); // Never reuse an existing queue or overwrite any captured evidence.
  writeOnce('stockroom.policy.json', { repository: localClone, revision: headSha, editable: ['backend/src/', 'frontend/src/', 'shared/src/'],
    tests: ['test'], install: true, loopback: true, testTimeoutSeconds: 90, model });
  const queue = openDemoQueue();
  try {
    await queue.register(repository, path('stockroom.policy.json'));
    const [discovery] = await queue.discover(repository);
    if (!discovery || discovery.error) throw new Error(discovery?.error ?? 'demo_discovery_failed');
    const job = queue.snapshot().jobs.find(exact);
    if (!job || job.status !== 'queued' || job.runId) throw new Error('reviewed_stockroom_revision_not_queued');
    writeReceipt('selection.json', { id: job.id, repository, pr, baseSha, headSha, preparedAt: time() } satisfies Selection & { preparedAt: string });
    console.log(`Isolated API and worker state root: ${root}`);
  } finally { queue.close(); }
}

function inspectSelection(stage: 'start' | 'resume') {
  const selection = readJson<Selection>(path('selection.json'));
  const queue = openDemoQueue();
  try {
    const { jobs, repositories } = queue.snapshot();
    const job = jobs.find((item) => item.id === selection.id);
    const repo = repositories.find((item) => item.id === repositoryId && item.enabled);
    if (!job || !repo || !exact(job) || repo.policy.model?.attemptsPerRole !== 1 || repo.policy.model.requestsPerAttempt !== 1) {
      throw new Error('demo_revision_or_economy_policy_mismatch');
    }
    if (stage === 'start' && (job.status !== 'queued' || job.runId)) throw new Error('demo_job_already_started');
    if (stage === 'resume') {
      const termination = readJson<Termination>(path('termination.json'));
      if (!job.runId || !['running', 'interrupted'].includes(job.status) || termination.signal !== 'SIGKILL' ||
          !termination.operatorRequested || termination.checkpoint.runId !== job.runId ||
          investigationBoundary(root, job.runId)?.checkpointId !== termination.checkpoint.checkpointId) throw new Error('demo_resume_boundary_mismatch');
      const pinned = readJson<{ model?: typeof model }>(join(root, '.tywin', job.runId, 'external.json'));
      if (pinned.model?.attemptsPerRole !== 1 || pinned.model.requestsPerAttempt !== 1) throw new Error('demo_pinned_policy_mismatch');
    }
    return job;
  } finally { queue.close(); }
}

async function work(stage: 'start' | 'resume') {
  if (!process.send || !process.connected) throw new Error('start_from_demo_supervisor');
  const reply = process.send.bind(process);
  const parentGone = () => process.exit(1);
  process.once('disconnect', parentGone);
  const job = inspectSelection(stage);
  const queue = openDemoQueue(stage === 'resume' ? undefined : (directory, options) => repairRepository(directory, {
    ...options,
    async onEvent(event) {
      // Omega awaits this callback. At this point journal + checkpoint are durable; no next node can launch.
      const checkpoint = investigationBoundary(directory, options.runId!, event);
      if (!checkpoint) return;
      const done = new Promise<never>(() => {});
      process.channel?.ref();
      reply(checkpoint);
      await done;
    },
  }));
  try {
    const result = await queue.work(job.id, headSha);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.current && result.status === 'repaired' ? 0 : 1;
  } finally {
    queue.close();
    process.off('disconnect', parentGone);
    if (process.connected) process.disconnect();
  }
}

async function supervise(stage: 'start' | 'resume') {
  if (stage === 'start' && !process.stdin.isTTY) throw new Error('an_interactive_terminal_is_required');
  const job = inspectSelection(stage);
  writeOnce(`${stage}-invoked.json`, { jobId: job.id, headSha, timestamp: time() }); // One initial launch and one resume only.
  const child = fork(import.meta.filename, ['--worker', stage], { cwd: root, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const closed = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
  const pid = child.pid;
  console.log(`${stage}: worker PID ${pid}, job ${job.id}${job.runId ? `, existing run ${job.runId}` : ''}`);
  if (stage === 'resume') {
    const [exitCode, signal] = await closed;
    writeReceipt('resume-exit.json', { timestamp: time(), pid, jobId: job.id, runId: job.runId, exitCode, signal });
    process.exitCode = exitCode ?? 1;
    return;
  }
  const checkpoint = await Promise.race([once(child, 'message').then(([record]) => record as InvestigationBoundary), closed.then(() => null)]);
  if (!checkpoint) {
    const [exitCode, signal] = await closed;
    writeReceipt('start-exit.json', { timestamp: time(), pid, exitCode, signal });
    throw new Error('worker_exited_before_demo_boundary');
  }
  const persisted = investigationBoundary(root, checkpoint.runId);
  if (!persisted || persisted.checkpointId !== checkpoint.checkpointId || persisted.workflowRunId !== checkpoint.workflowRunId) throw new Error('demo_checkpoint_mismatch');
  writeReceipt('boundary.json', { observedAt: time(), pid, jobId: job.id, ...persisted });
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const abort = new AbortController();
  let operatorRequested = false;
  void closed.then(() => abort.abort());
  try {
    await terminal.question('Worker held after Investigator. Record Time Machine, then press Enter to send SIGKILL: ', { signal: abort.signal });
    operatorRequested = child.kill('SIGKILL'); // Child handle, never a shell PID or process group.
  } catch (error) { if (!abort.signal.aborted) throw error; }
  finally { terminal.close(); }
  const [exitCode, signal] = await closed;
  writeReceipt('termination.json', { timestamp: time(), pid, checkpoint: persisted, operatorRequested, exitCode, signal });
  if (!operatorRequested || signal !== 'SIGKILL') throw new Error('demo_sigkill_not_observed');
}

if (process.argv[1] === import.meta.filename) {
  try {
    const [action, argument] = process.argv.slice(2);
    if (action === 'prepare') await prepare(argument);
    else if (action === 'start' || action === 'resume') await supervise(action);
    else if (action === '--worker' && (argument === 'start' || argument === 'resume')) await work(argument);
    else throw new Error('usage: recovery-demo.ts prepare <stockroom-checkout> | start | resume');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'recovery_demo_failed');
    process.exitCode = 1;
    process.channel?.unref();
  }
}
