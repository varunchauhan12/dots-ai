import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AgentWorkflowRunner, OmegaRuntime, SqliteOmegaDurableTaskJournalStore, ToolRegistry, defineWorkflow, inputStep, tool, toolStep } from '@future-agi/omega-core';
import type { AgentWorkflowStreamEvent, JsonValue } from '@future-agi/omega-core';
import { authorize, gitDiff, snapshotCommit } from './external-git.ts';
import type { Target } from './external-git.ts';
import { defaultModelLimits, parseEdits, parsePolicy } from './external-policy.ts';
import type { Edit, Policy } from './external-policy.ts';
import type { JobContext } from './queue-contract.ts';
import type { WorkflowControls } from './shift-contract.ts';
import { confinedLaunch, runSuite } from './external-tests.ts';
import type { Launch, TestResult } from './external-tests.ts';
import { InvalidSpecialistOutput, parseDiagnosis, parseReview, runSpecialist } from './external-worker.ts';
import type { Role, Specialist } from './external-worker.ts';
import { applyEdits, repairContext, verifyTracked } from './external-workspace.ts';
import { atomicJson, openRun, readJson } from './recovery.ts';
import type { Terminal } from './recovery.ts';
import { readSonar } from './sonar.ts';
import type { ReadSonar } from './sonar.ts';
import { missingSonar } from './sonar-contract.ts';
import type { SonarEvidence, SonarVerification } from './sonar-contract.ts';

export type ExternalOptions = {
  policyFile?: string;
  runId?: string;
  queued?: { job: JobContext; policy: Policy };
  controls?: WorkflowControls;
  onStart?: (runId: string) => void;
  onEvent?: (event: AgentWorkflowStreamEvent) => void | Promise<void>;
};
type Services = { launch: Launch; specialist: Specialist; sonar?: ReadSonar };
type RunTarget = Target & { workflowVersion?: 2; job?: JobContext };
const production = { launch: confinedLaunch, specialist: runSpecialist };

function proposedEdits(output: unknown) {
  try { return parseEdits((output as { edits?: unknown } | null)?.edits); }
  catch { throw new InvalidSpecialistOutput(); }
}

export async function repairRepository(root: string, options: ExternalOptions, services: Services = production) {
  root = realpathSync(root);
  // New authorization must come from an operator-supplied policy, never from repository files.
  const policy = options.policyFile && resolve(root, options.policyFile);
  if (Boolean(policy) === Boolean(options.runId)) throw new Error('external_policy_or_run_id_required');
  const targetOnStart = policy ? authorize(parsePolicy(readJson<unknown>(policy), dirname(policy)), join(root, '.tywin')) : undefined;
  const store = openRun(root, options.runId, Boolean(options.queued));
  try {
    const config = join(store.runDir, 'external.json');
    if (targetOnStart) atomicJson(config, { ...targetOnStart, workflowVersion: 2 });
    if (options.queued && !existsSync(config) && !store.saved && !store.identity.originalWorkflowRunId) {
      const { job, policy: queuePolicy } = options.queued;
      const pinned = authorize({ ...queuePolicy, revision: job.headSha }, join(root, '.tywin'));
      if (pinned.commit !== job.headSha) throw new Error('job_head_mismatch');
      atomicJson(config, { ...pinned, workflowVersion: 2, job });
    }
    const target = readJson<RunTarget>(config);
    if (JSON.stringify(target.job) !== JSON.stringify(options.queued?.job)) throw new Error('queue_run_requires_matching_job');
    options.onStart?.(store.runId);
    const terminal = store.saved?.terminal ?? await execute(store, target, options, services);
    const loadTests = (stage: string) => {
      const path = join(store.runDir, `${stage}-tests.json`);
      return existsSync(path) ? readJson<{ results: TestResult[] }>(path).results : [];
    };
    const sonar = target.sonar ? {
      baseline: savedSonar(store.runDir) ?? missingSonar(target.sonar, target.commit),
      candidate: existsSync(join(store.runDir, 'handoff-repair_engineer.json')) ? 'not_analyzed' : 'not_applicable',
      testVerified: terminal.outcome === 'repair_validated',
      qualityGateVerified: false,
    } satisfies SonarVerification : undefined;
    const report = { ...terminal,
      ...(sonar ? { sonar } : {}), runId: store.runId, originalWorkflowRunId: store.identity.originalWorkflowRunId,
      repository: target.repository, revision: target.revision, commit: target.commit,
      ...(target.job ? { job: target.job } : {}),
      tests: target.tests, baseline: loadTests('baseline'), validation: loadTests('validation'),
      ...(target.workflowVersion === 2 ? { modelLimits: target.model ?? defaultModelLimits } : {}),
      handoffs: (['investigator', 'repair_engineer', 'reviewer'] as const).flatMap((role) => {
        const artifact = `handoff-${role}.json`;
        return existsSync(join(store.runDir, artifact)) ? [{ role, artifact }] : [];
      }),
      diff: terminal.outcome === 'repair_validated' ? 'repair.diff' : null };
    atomicJson(join(store.runDir, 'report.json'), report);
    store.log('external.result', { ...terminal, ...target.job });
    return { ...report, runDir: store.runDir };
  } finally {
    store.close();
  }
}

const sonarFile = 'sonar-baseline.json';
function savedSonar(directory: string) {
  const path = join(directory, sonarFile);
  return existsSync(path) ? readJson<SonarEvidence>(path) : undefined;
}

async function execute(store: ReturnType<typeof openRun>, target: RunTarget, options: ExternalOptions, services: Services) {
  const { runDir, saved, runId } = store;
  const controls = options.controls;
  const log = (kind: string, fields: Record<string, string | number | null> = {}) => {
    store.log(kind, { ...target.job, ...fields });
    controls?.event(kind, { ...fields, runId });
  };
  const launch: Launch = (command) => services.launch({ ...command, ...(controls ? { signal: controls.signal } : {}) });
  let outcome = 'external_workflow_failed';
  let terminal: Terminal | undefined;
  const withScratch = async <T>(fn: (scratch: string) => Promise<T>): Promise<T> => {
    const scratch = mkdtempSync(join(runDir, 'scratch-'));
    try {
      controls?.signal.throwIfAborted();
      return await fn(scratch);
    }
    catch (error) {
      // Persist only Tywin error codes; arbitrary process diagnostics stay in private test artifacts.
      if (error instanceof Error && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(error.message)) outcome = error.message;
      throw new Error(outcome);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  };
  const checked = (scratch: string, name: string) => {
    const workspace = join(scratch, name);
    mkdirSync(workspace);
    return { workspace, files: snapshotCommit(target, workspace) };
  };
  const baseline = () => readJson<{ results: TestResult[] }>(join(runDir, 'baseline-tests.json')).results;
  const limits = target.model ?? defaultModelLimits;
  const context = (scratch: string) => {
    const { workspace, files } = checked(scratch, 'context');
    return JSON.parse(repairContext(target, workspace, files, baseline())) as JsonValue;
  };
  const sonarContext = () => {
    const evidence = target.sonar && savedSonar(runDir);
    if (!evidence || evidence.status !== 'current' || evidence.analyzedRevision !== target.commit) return {};
    return { sonar: evidence };
  };
  const policy = { editable: target.editable, existingFilesOnly: true, testsAndConfigurationProtected: true };
  async function handoff<T extends JsonValue>(role: Role, root: string, payload: object, parse: (value: unknown) => T, signal?: AbortSignal) {
    const attempts = Math.min(limits.attemptsPerRole, (controls?.maxRetries ?? limits.attemptsPerRole) + 1);
    for (let attempt = 1; attempt <= attempts; attempt++) {
      signal?.throwIfAborted();
      const reservation = controls?.reserve(limits.requestsPerAttempt);
      log('agent.attempt.started', { schemaVersion: 1, role, attempt });
      let output: T;
      try {
        output = parse(await services.specialist({ role, root, context: JSON.stringify(payload), limits: { ...limits, requestsPerAttempt: reservation?.cap ?? limits.requestsPerAttempt }, signal,
          ...(reservation ? { onModelSteps: reservation.observed } : {}) }));
      } catch (error) {
        const invalid = error instanceof InvalidSpecialistOutput;
        const retry = invalid && attempt < attempts && !signal?.aborted;
        log('agent.attempt.finished', { schemaVersion: 1, role, attempt, status: invalid ? 'invalid_output' : 'failed' });
        if (retry) continue;
        if (invalid) throw new Error(`${role}_invalid_output`);
        throw error;
      }
      const artifact = `handoff-${role}.json`;
      atomicJson(join(runDir, artifact), { schemaVersion: 1, runId, role, attempt, output, ...sonarContext() });
      log('agent.attempt.finished', { schemaVersion: 1, role, attempt, status: 'succeeded', artifact });
      return output;
    }
    throw new Error('model_budget_exhausted');
  }
  const detect = tool({ name: 'detect', description: 'Run approved test scripts on the pinned revision.', annotations: { idempotent: true }, execute: () => withScratch(async (scratch) => {
    const { workspace, files } = checked(scratch, 'baseline');
    const tests = await runSuite(target, workspace, launch, join(runDir, 'baseline-tests.json'), verifyTracked(workspace, files));
    if (target.sonar) {
      const evidence = savedSonar(runDir) ?? await (services.sonar ?? readSonar)(target.sonar, target.commit, controls?.signal)
        .catch(() => missingSonar(target.sonar!, target.commit));
      atomicJson(join(runDir, sonarFile), evidence);
      log('sonar.baseline.recorded', { status: evidence.status, gate: evidence.gate, analyzedRevision: evidence.analyzedRevision,
        findingsStatus: evidence.findingsStatus, findingsCount: evidence.findings.length });
    }
    if (tests.some((test) => test.status === 'unavailable')) throw new Error('test_results_unavailable');
    return { needsRepair: tests.some((test) => test.status === 'failed') };
  }) });
  const investigate = tool({ name: 'investigate', description: 'Delegate root-cause diagnosis.', annotations: { idempotent: false },
    execute: ({ needsRepair }: { needsRepair: boolean }, toolContext) => withScratch(async (scratch) => ({
      diagnosis: needsRepair ? await handoff('investigator', scratch, { repository: context(scratch), policy, ...sonarContext() }, parseDiagnosis, toolContext.signal) : null,
    })),
  });
  const repair = tool({ name: 'repair', description: 'Delegate a scoped repair proposal.', annotations: { idempotent: false },
    execute: ({ needsRepair, diagnosis }: { needsRepair: boolean; diagnosis?: JsonValue }, toolContext) => withScratch(async (scratch) => {
      if (!needsRepair) return { edits: [] as Edit[] };
      return { edits: await handoff('repair_engineer', scratch, { repository: context(scratch), diagnosis: diagnosis ?? null, policy, ...sonarContext() }, proposedEdits, toolContext.signal) };
    }),
  });
  const enforce = tool({ name: 'enforce', description: 'Check proposed edits against the authorized policy and original file contents.', annotations: { idempotent: true },
    execute: ({ edits }: { edits: JsonValue }) => withScratch(async (scratch) => {
      if (Array.isArray(edits) && edits.length === 0) return { patch: '' };
      checked(scratch, 'before');
      const { workspace, files } = checked(scratch, 'after');
      const patch = gitDiff(scratch, applyEdits(target, workspace, files, parseEdits(edits)));
      if (patch.length > 64_000) throw new Error('proposal_diff_too_large');
      return { patch };
    }),
  });
  const review = tool({ name: 'review', description: 'Delegate independent review of the policy-checked diff.', annotations: { idempotent: false },
    execute: ({ diagnosis, patch }: { diagnosis: JsonValue; patch: string }, toolContext) => withScratch(async (scratch) => ({
      verdict: !patch ? 'skipped' : (await handoff('reviewer', scratch, { repository: context(scratch), diagnosis, patch, policy, ...sonarContext() }, parseReview, toolContext.signal)).verdict,
    })),
  });
  const validate = tool({ name: 'validate', description: 'Check the proposal with the original test suite and emit a review-only diff.',
    annotations: { idempotent: true }, execute: ({ edits, verdict }: { edits: JsonValue; verdict?: string }) => withScratch(async (scratch) => {
      if (Array.isArray(edits) && edits.length === 0) return { outcome: 'already_passing' };
      if (target.sonar) log('sonar.candidate.not_analyzed', { status: 'not_analyzed', reason: 'candidate_scanning_disabled' });
      if (target.workflowVersion === 2 && verdict !== 'approve') throw new Error('review_rejected');
      checked(scratch, 'before');
      const { workspace, files } = checked(scratch, 'after');
      const changed = applyEdits(target, workspace, files, parseEdits(edits));
      const tests = await runSuite(target, workspace, launch, join(runDir, 'validation-tests.json'), verifyTracked(workspace, files));
      controls?.signal.throwIfAborted();
      if (tests.some((test) => test.status !== 'passed')) throw new Error('validation_failed');
      if (baseline().some((test, index) => test.inventory !== tests[index].inventory || test.total !== tests[index].total)) throw new Error('test_inventory_changed');
      const diff = join(runDir, 'repair.diff');
      const patch = gitDiff(scratch, changed);
      if (!existsSync(diff) || readFileSync(diff, 'utf8') !== patch) {
        // A previous interrupted validation may already have published exactly this diff.
        const tmp = `${diff}.tmp`;
        writeFileSync(tmp, patch, { mode: 0o600 });
        renameSync(tmp, diff);
      }
      return { outcome: 'repair_validated' };
    }),
  });
  const tools = new ToolRegistry();
  for (const step of [detect, investigate, repair, enforce, review, validate]) tools.register(step);
  const needsRepair = '{{nodes.detect.content.needsRepair}}';
  const diagnosis = '{{nodes.investigate.content.diagnosis}}';
  const edits = '{{nodes.repair.content.edits}}';
  const v2 = target.workflowVersion === 2;
  const { workflow } = defineWorkflow({ id: v2 ? 'tywin-external-v2' : 'tywin-external-v1', name: 'External repository repair', steps: [
    inputStep(), toolStep('detect', 'detect', { arguments: {} }),
    ...(v2 ? [toolStep('investigate', 'investigate', { arguments: { needsRepair } })] : []),
    toolStep('repair', 'repair', { arguments: v2 ? { needsRepair, diagnosis } : { needsRepair } }),
    ...(v2 ? [
      toolStep('enforce', 'enforce', { arguments: { edits } }),
      toolStep('review', 'review', { arguments: { diagnosis, patch: '{{nodes.enforce.content.patch}}' } }),
    ] : []),
    toolStep('validate', 'validate', { arguments: v2 ? { edits, verdict: '{{nodes.review.content.verdict}}' } : { edits } }),
  ] });
  const journal = await SqliteOmegaDurableTaskJournalStore.open(join(runDir, 'tool-journal.sqlite'));
  try {
    const runner = new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools }), journal: { store: journal, runId }, async onEvent(event) {
      if (event.kind === 'workflow.started') store.identify(event.workflowRunId);
      if (event.kind === 'workflow.step.failed' && ['investigate', 'repair', 'review'].includes(event.nodeId ?? '') &&
        event.error?.includes('its external effect is indeterminate')) outcome = `${event.nodeId}_indeterminate`;
      if (event.kind === 'workflow.checkpointed' && event.checkpoint) {
        const { checkpoint, workflowRunId } = event;
        if (checkpoint.phase === 'failed') terminal = { status: 'failed', outcome };
        if (checkpoint.phase === 'finished') {
          const state = checkpoint.state as { nodes?: { validate?: { content?: { outcome?: string } } } };
          const result = state.nodes?.validate?.content?.outcome;
          terminal = result === 'repair_validated' || result === 'already_passing' ? { status: 'succeeded', outcome: result } : { status: 'failed', outcome };
        }
        store.checkpoint({ ...target.job, runId, workflowRunId, checkpoint, ...(terminal ? { terminal } : {}) });
      }
      log(event.kind, { workflowRunId: event.workflowRunId, nodeId: event.nodeId ?? null,
        ...(event.checkpoint ? { checkpointId: event.checkpoint.id, phase: event.checkpoint.phase } : {}) });
      await options.onEvent?.(event);
    } });
    const input = { input: {}, signal: controls?.signal };
    if (saved) {
      log('run.resuming', { workflowRunId: saved.workflowRunId, checkpointId: saved.checkpoint.id });
      await runner.resume(workflow, input, { checkpoint: saved.checkpoint, runId: saved.workflowRunId });
    } else await runner.run(workflow, input);
    if (!terminal && controls?.signal.aborted) throw new Error('shift_job_timeout');
    return terminal ?? { status: 'failed', outcome } satisfies Terminal;
  } finally { journal.close(); }
}
