import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentWorkflowRunner, OmegaRuntime, SqliteOmegaDurableTaskJournalStore, ToolRegistry, defineWorkflow, inputStep, tool, toolStep } from '@future-agi/omega-core';
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from '@future-agi/omega-core';
import { runContract } from './contract.ts';
import { atomicJson, openRun, readJson } from './recovery.ts';
import type { Terminal } from './recovery.ts';
import { tirionWorker } from './tirion.ts';
import type { Worker } from './tirion.ts';

const files = ['backend.ts', 'frontend.ts', 'users-path.ts', 'users.contract.ts'] as const;
const routeFile = 'users-path.ts';

function snapshot(sample: string) {
  if (!lstatSync(sample).isDirectory()) throw new Error('sample_not_a_directory');
  return files.map((file) => {
    const path = join(sample, file);
    if (!lstatSync(path).isFile()) throw new Error('sample_file_not_regular');
    return readFileSync(path, 'utf8');
  });
}

function fingerprint(contents: string[]) {
  return createHash('sha256').update(JSON.stringify(contents)).digest('hex');
}

type RunOptions = {
  runId?: string;
  onStart?: (runId: string) => void;
  onEvent?: (event: AgentWorkflowStreamEvent) => void | Promise<void>;
  afterPromotion?: () => void | Promise<void>;
};

export async function runMaintenance(root: string, worker: Worker = tirionWorker, options: RunOptions = {}) {
  root = realpathSync(root);
  const store = openRun(root, options.runId);
  try {
    options.onStart?.(store.runId);
    if (store.saved?.terminal) return resultFor(store, store.saved.terminal);
    const journal = await SqliteOmegaDurableTaskJournalStore.open(join(store.runDir, 'tool-journal.sqlite'));
    try {
      return await execute(root, worker, options, store, journal);
    } finally {
      journal.close();
    }
  } finally {
    store.close();
  }

}

type RunStore = ReturnType<typeof openRun>;

function resultFor(store: RunStore, terminal: Terminal) {
  return { ...terminal, runId: store.runId, originalWorkflowRunId: store.identity.originalWorkflowRunId, runDir: store.runDir };
}

async function execute(root: string, worker: Worker, options: RunOptions, store: RunStore, journal: SqliteOmegaDurableTaskJournalStore) {
  const { log, runDir, saved, runId } = store;
  const sample = join(root, 'sample');
  const staged = join(runDir, 'candidate');
  const intentFile = join(runDir, 'promotion.json');
  let outcome = 'workflow_failed';
  const fail = (reason: string): never => {
    outcome = reason;
    throw new Error(reason);
  };

  const detect = tool({ name: 'detect', description: 'Run the users contract against the original sample.', annotations: { readOnly: true }, execute: () => {
    const baseline = fingerprint(snapshot(sample));
    const result = runContract(sample);
    log('contract.baseline', result);
    if (result.status !== 'passed' && result.status !== 'http_404') fail(result.status);
    if (fingerprint(snapshot(sample)) !== baseline) fail('sample_changed_during_detection');
    return { ...result, baseline };
  } });
  const repair = tool({ name: 'repair', description: 'Ask Tirion for a scoped route correction.',
    annotations: { idempotent: false }, inputSchema: { status: 'string', baseline: 'string' },
    execute: async ({ status, baseline }: { status: string; baseline: string }) => {
      const before = snapshot(sample);
      if (fingerprint(before) !== baseline) fail('sample_changed_during_repair');
      if (status === 'passed') return { status: 'skipped', usersPath: '' };
      log('tirion.started');
      const proposal = await worker({ root, backend: before[0], frontend: before[1], route: before[2] });
      log('tirion.finished', { status: proposal.status, exitCode: proposal.status === 'proposed' ? 0 : proposal.exitCode ?? null });
      if (proposal.status !== 'proposed') return fail(`tirion_${proposal.status}`);
      if (proposal.usersPath.length > 64 || !/^\/api\/(?:[a-z0-9-]+\/)*users$/.test(proposal.usersPath)) fail('tirion_invalid_output');
      return { status: 'proposed', usersPath: proposal.usersPath };
    },
  });
  const validate = tool({ name: 'validate', description: 'Verify the proposal in isolation and apply it only after a passing test.',
    annotations: { idempotent: true }, inputSchema: { status: 'string', usersPath: 'string', baseline: 'string' },
    execute: async ({ status, usersPath, baseline }: { status: string; usersPath: string; baseline: string }) => {
      const before = snapshot(sample);
      const current = fingerprint(before);
      if (status === 'skipped') {
        if (current !== baseline) fail('sample_changed_during_repair');
        return { status: 'already_passing', exitCode: 0 };
      }
      const source = `export const usersPath = ${JSON.stringify(usersPath)};\n`;
      const intent = existsSync(intentFile) ? readJson<{ baseline: string; after: string; usersPath: string }>(intentFile) : undefined;
      if (intent?.baseline === baseline && intent.usersPath === usersPath && current === intent.after) {
        log('promotion.reconciled');
        return { status: 'repaired', exitCode: 0 };
      }
      if (current !== baseline) fail('sample_changed_during_repair');
      const after = before.map((content, index) => files[index] === routeFile ? source : content);
      rmSync(staged, { recursive: true, force: true });
      mkdirSync(staged, { mode: 0o700 });
      files.forEach((file, index) => writeFileSync(join(staged, file), after[index]));
      const result = runContract(staged);
      log('contract.candidate', result);
      if (result.status !== 'passed') fail(`validation_${result.status}`);
      if (fingerprint(snapshot(sample)) !== baseline) fail('sample_changed_during_repair');
      atomicJson(intentFile, { baseline, after: fingerprint(after), usersPath });
      renameSync(join(staged, routeFile), join(sample, routeFile));
      await options.afterPromotion?.();
      log('promotion.applied');
      return { status: 'repaired', exitCode: result.exitCode };
    },
  });

  const steps = [detect, repair, validate];
  const tools = new ToolRegistry();
  for (const step of steps) tools.register(step);
  const { workflow } = defineWorkflow({
    id: 'tywin-sample-recovery', name: 'Repair users API contract',
    steps: [
      inputStep(),
      toolStep('detect', 'detect', { arguments: {} }),
      toolStep('repair', 'repair', { arguments: { status: '{{nodes.detect.content.status}}', baseline: '{{nodes.detect.content.baseline}}' } }),
      toolStep('validate', 'validate', { arguments: {
        status: '{{nodes.repair.content.status}}', usersPath: '{{nodes.repair.content.usersPath}}', baseline: '{{nodes.detect.content.baseline}}',
      } }),
    ],
  });
  let terminal: Terminal | undefined;
  const runner = new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools }), journal: { store: journal, runId }, async onEvent(event) {
    if (event.kind === 'workflow.started') store.identify(event.workflowRunId);
    if (event.kind === 'workflow.step.failed' && event.nodeId === 'repair' && event.error?.includes('its external effect is indeterminate')) {
      outcome = 'repair_indeterminate';
    }
    log(event.kind, { workflowRunId: event.workflowRunId, nodeId: event.nodeId ?? null });
    if (event.kind === 'workflow.checkpointed' && event.checkpoint) {
      const { checkpoint, workflowRunId } = event;
      terminal = terminalState(checkpoint, outcome);
      store.checkpoint({ runId, workflowRunId, checkpoint, ...(terminal ? { terminal } : {}) });
    }
    await options.onEvent?.(event);
  } });
  try {
    if (saved) {
      log('run.resuming', { workflowRunId: saved.workflowRunId });
      await runner.resume(workflow, { input: saved.checkpoint.state.input ?? {} }, { checkpoint: saved.checkpoint, runId: saved.workflowRunId });
    } else {
      await runner.run(workflow, { input: {} });
    }
    const result = terminal ?? { status: 'failed', outcome };
    log('run.result', result);
    return resultFor(store, result);
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

function terminalState(checkpoint: AgentWorkflowCheckpoint, failure: string): Terminal | undefined {
  if (checkpoint.phase === 'failed') return { status: 'failed', outcome: failure };
  if (checkpoint.phase !== 'finished') return undefined;
  const state = checkpoint.state as { nodes?: { validate?: { content?: { status?: string } } } };
  const outcome = state.nodes?.validate?.content?.status;
  return outcome === 'repaired' || outcome === 'already_passing'
    ? { status: 'succeeded', outcome }
    : { status: 'failed', outcome: 'missing_validation_result' };
}
