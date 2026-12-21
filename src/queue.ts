import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { authorize, githubOrigin } from './external-git.ts';
import { parsePolicy } from './external-policy.ts';
import { repairRepository } from './external.ts';
import { commitSha, repositoryName } from './github.ts';
import type { GitHub } from './github.ts';
import type { JobContext, JobStatus, Repository } from './queue-contract.ts';
import { openQueue } from './queue-store.ts';
import { readJson } from './recovery.ts';
import { sonarProject } from './sonar-contract.ts';
import type { WorkflowControls } from './shift-contract.ts';

export function createQueue(root: string, github: GitHub, repair = repairRepository) {
  root = realpathSync(root);
  const state = join(root, '.tywin');
  const store = openQueue(root);
  async function sync(repository: Repository) {
    const live = await github.repository(repository.name);
    if (live.id !== repository.id) throw new Error('github_repository_identity_mismatch');
    const pulls = await github.openPulls(repository.name, repository.id);
    store.sync(repository, pulls);
    return { repository: repository.name, open: pulls.length };
  }
  return {
    close: store.close,
    register: (input: string, file: string) => store.exclusive(async () => {
      const name = repositoryName(input);
      const path = resolve(root, file);
      const { repository, commit: _commit, revision: _revision, ...policy } = authorize(parsePolicy(readJson<unknown>(path), dirname(path)), state);
      if (githubOrigin(repository) !== name) throw new Error('github_origin_mismatch');
      const identity = await github.repository(name);
      const registered = { ...identity, enabled: true, policy: { ...policy, repository } };
      store.register(registered);
      return registered;
    }),
    configureSonar: (input: string, projectKey: string, branch?: string) => store.exclusive(async () => {
      const repo = store.repository(repositoryName(input));
      const { sonar: _old, ...policy } = repo.policy;
      if (projectKey === '--off') {
        if (branch !== undefined) throw new Error('invalid_sonar_project');
        store.setPolicy(repo.id, policy);
      } else store.setPolicy(repo.id, { ...policy, sonar: sonarProject({ projectKey, branch }) });
      return store.repository(repo.name);
    }),
    setEnabled: (input: string, enabled: boolean) => store.exclusive(async () => {
      const name = repositoryName(input);
      store.setEnabled(name, enabled);
      return store.repository(name);
    }),
    discover: (input?: string) => store.exclusive(async () => {
      const enabled = (input ? [store.repository(repositoryName(input))] : store.repositories()).filter((repo) => repo.enabled);
      const results: { repository: string; open?: number; error?: string }[] = [];
      for (const repository of enabled) {
        try { results.push(await sync(repository)); }
        catch (error) { results.push({ repository: repository.name, error: errorCode(error) }); }
      }
      return results;
    }),
    // Publication reads the existing queue without reconciling claims or taking the worker lock.
    snapshot: () => ({ repositories: store.repositories(), jobs: store.jobs() }),
    async status() {
      try { await store.exclusive(async () => store.interruptAbandoned()); }
      catch (error) { if (errorCode(error) !== 'queue_busy') throw error; }
      return { repositories: store.repositories(), jobs: store.jobs() };
    },
    work: (id: number, approvedHead: string, controls?: WorkflowControls) => store.exclusive(async () => {
      if (!Number.isSafeInteger(id) || id < 1 || !commitSha.test(approvedHead)) throw new Error('invalid_job_approval');
      store.interruptAbandoned();
      let job = store.job(id);
      if (job.headSha !== approvedHead) throw new Error('job_approval_mismatch');
      const repository = store.repository(job.repository);
      if (!repository.enabled) throw new Error('repository_paused');
      await sync(repository);
      job = store.job(id);
      if (!job.current) throw new Error('job_no_longer_current');
      if (job.headRepositoryId !== repository.id) {
        store.status(id, 'needs_human_review', 'untrusted_pr_head', job.runId);
        return store.job(id);
      }
      if (job.status !== 'queued' && job.status !== 'interrupted') return job;
      const owner = store.shiftOwner(id);
      if (owner && owner !== controls?.shiftId) throw new Error('job_owned_by_shift');
      const policy = { ...repository.policy, revision: job.headSha };
      if (githubOrigin(policy.repository) !== repository.name) throw new Error('github_origin_mismatch');
      // No network or implicit fetch here. Missing commits must be fetched by the operator.
      if (authorize(policy, state).commit !== job.headSha) throw new Error('job_head_mismatch');
      const runId = job.runId ?? `run-${randomUUID()}`;
      const context: JobContext = { jobId: id, repositoryId: repository.id, githubRepository: repository.name,
        prNumber: job.number, baseSha: job.baseSha, headSha: job.headSha, ...(controls ? { shiftId: controls.shiftId } : {}) };
      controls?.signal.throwIfAborted();
      if (controls) store.claimForShift(id, controls.shiftId);
      store.status(id, 'running', null, runId);
      controls?.event('job.claimed', { runId });
      try {
        const report = await repair(root, { runId, queued: { job: context, policy }, controls });
        await sync(repository);
        if (store.job(id).headRepositoryId !== repository.id) {
          store.status(id, 'needs_human_review', 'untrusted_pr_head', runId);
        } else {
          store.status(id, outcomeStatus(report.outcome), report.outcome, runId);
        }
      } catch (error) {
        store.status(id, 'interrupted', errorCode(error), runId);
      }
      return store.job(id);
    }),
  };
}

export function errorCode(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(message) ? message : 'queue_operation_failed';
}

function outcomeStatus(outcome: string): JobStatus {
  if (outcome === 'already_passing') return 'healthy';
  if (outcome === 'repair_validated') return 'repaired';
  if (outcome.endsWith('_indeterminate')) return 'needs_human_review';
  if (outcome === 'review_rejected' || outcome.startsWith('proposal_')) return 'rejected';
  return 'failed';
}
