import { createHash, timingSafeEqual } from 'node:crypto';
import { githubOrigin } from './external-git.ts';
import { commitSha } from './github.ts';
import { verifyPublicationArtifact } from './publication-artifact.ts';
import { branchRef } from './publication-github.ts';
import type { MergeMethod, PublicationGitHub, RequiredCheck } from './publication-github.ts';
import { openPublicationStore } from './publication-store.ts';
import type { Job, Repository } from './queue-contract.ts';
import type { MergeApproval, PublicationApproval, PublicationCheck, PublicationCode, PublicationEligibility, PublicationProblem,
  PublicationView, PublishApproval, RevisionApproval } from './publication-contract.ts';

const messages: Record<PublicationCode, string> = {
  publication_disabled: 'Repair publication is not enabled on this server.',
  merge_disabled: 'This server is configured to publish only. Review and merge manually on GitHub.',
  approval_required: 'Direct operator authorization is required for this action.',
  invalid_approval: 'Submit the action and all exact revision and artifact fields from the eligibility response.',
  approval_mismatch: 'The reviewed revision or patch no longer matches this approval.',
  repair_not_verified: 'This job does not have a completed, verified repair.',
  repair_artifact_invalid: 'The stored patch, checkpoint, test evidence or edit scope could not be verified.',
  revision_stale: 'The PR is closed or its repository, base, head or branch no longer matches the approved revision.',
  repository_not_authorized: 'The enabled repository and PR branches must be explicitly authorized for publication.',
  already_attempted: 'This operation was already attempted or a prior operation on this PR needs reconciliation. Do not retry it blindly.',
  checks_pending: 'Required checks are still pending for the published revision.',
  checks_failed: 'One or more required checks did not pass for the published revision.',
  checks_unavailable: 'Required check evidence is missing or could not be verified.',
  checks_stale: 'Check evidence does not match the published revision.',
  branch_protection_blocked: 'GitHub did not confirm that strict branch rules and the PR allow merging.',
  publication_not_confirmed: 'A confirmed publication is required before a separate merge approval.',
  github_unavailable: 'GitHub did not provide enough read-only evidence to proceed.',
  github_write_rejected: 'GitHub rejected the mutation; inspect the operation before acting manually.',
  github_write_uncertain: 'GitHub did not confirm the result. Reconcile it on GitHub; Tywin will not resend the mutation.',
};

export const publicationProblem = (error: PublicationCode): PublicationProblem => ({ error, message: messages[error] });
const blocked = (code: PublicationCode) => ({ eligible: false as const, ...publicationProblem(code) });
const hash = (value: string) => createHash('sha256').update(value).digest();
const revisionKeys = ['baseSha', 'headSha', 'baseRef', 'headRef'] as const;
const sameRevision = (a: RevisionApproval, b: RevisionApproval) => revisionKeys.every((key) => a[key] === b[key]);

export function parsePublicationApproval(action: PublicationApproval['action'], value: Record<string, unknown>): PublicationApproval {
  const { baseSha, headSha, baseRef, headRef, patchSha256 } = value;
  const sha = (text: unknown): text is string => typeof text === 'string' && commitSha.test(text);
  if (value.action !== action || Object.keys(value).length !== (action === 'publish' ? 6 : 5) ||
      !sha(baseSha) || !sha(headSha) || !branchRef(baseRef) || !branchRef(headRef) ||
      (action === 'merge' && Object.hasOwn(value, 'patchSha256'))) throw new Error('invalid_approval');
  const revision = { baseSha, headSha, baseRef, headRef };
  if (action === 'merge') return { action, ...revision };
  if (typeof patchSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(patchSha256)) throw new Error('invalid_approval');
  return { action, ...revision, patchSha256 };
}

export type PublicationPolicy = { repositoryId: number; baseRef: string; headPrefix: string; checks: RequiredCheck[]; mergeMethod?: MergeMethod };
type QueueSnapshot = { jobs: Job[]; repositories: Repository[] };

export function createPublication(root: string, snapshot: () => QueueSnapshot, operatorSecret: string,
    policies: ReadonlyMap<string, PublicationPolicy>, github: PublicationGitHub) {
  const store = openPublicationStore(root);
  const secretHash = hash(operatorSecret);
  function context(id: number) {
    const { jobs, repositories } = snapshot();
    const job = jobs.find((row) => row.id === id);
    if (!job) throw new Error('job_not_found');
    const repo = repositories.find((row) => row.id === job.repositoryId);
    const policy = policies.get(job.repository);
    return { job, repo, policy };
  }
  type Context = ReturnType<typeof context>;
  function assertAuthorized({ job, repo, policy }: Context) {
    if (!repo?.enabled || repo.name !== job.repository || policy?.repositoryId !== job.repositoryId ||
        job.headRepositoryId !== job.repositoryId) throw new Error('repository_not_authorized');
    try { if (githubOrigin(repo.policy.repository) !== repo.name) throw new Error(); }
    catch { throw new Error('repository_not_authorized'); }
    return { repo, policy };
  }
  async function live(ctx: Context, head: string, approved?: RevisionApproval): Promise<RevisionApproval> {
    const { policy } = assertAuthorized(ctx);
    const { job } = ctx;
    const { open, draft, ...revision } = await github.pull(job);
    if (!open || draft || revision.baseSha !== job.baseSha || revision.headSha !== head ||
        (approved && !sameRevision(approved, revision))) throw new Error('revision_stale');
    if (revision.baseRef !== policy.baseRef || !revision.headRef.startsWith(policy.headPrefix) || revision.headRef === revision.baseRef) {
      throw new Error('repository_not_authorized');
    }
    return revision;
  }
  function eligible<T extends PublicationApproval>(approval: T): PublicationEligibility<T> { return { eligible: true, approval }; }
  function reason(error: unknown, fallback: PublicationCode): PublicationCode {
    return error instanceof Error && Object.hasOwn(messages, error.message) ? error.message as PublicationCode : fallback;
  }
  function artifactFor(ctx: Context) {
    const { repo } = assertAuthorized(ctx);
    try { return verifyPublicationArtifact(root, ctx.job, repo); }
    catch (error) { throw new Error(reason(error, 'repair_artifact_invalid')); }
  }
  async function publishEligibility(ctx: Context) {
    const artifact = artifactFor(ctx);
    const revision = await live(ctx, ctx.job.headSha);
    return { approval: { action: 'publish', ...revision, patchSha256: artifact.patchSha256 } satisfies PublishApproval, changes: artifact.changes };
  }
  async function mergeEligibility(ctx: Context, published: PublicationView['publication']) {
    const { policy } = assertAuthorized(ctx);
    if (!policy.mergeMethod) throw new Error('merge_disabled');
    if (published?.state !== 'succeeded' || !published.commitSha) throw new Error('publication_not_confirmed');
    const expected = { ...published.approval, headSha: published.commitSha };
    const revision = await live(ctx, published.commitSha, expected);
    const checks = await github.checks(ctx.job, revision, policy.checks);
    const priority = ['stale', 'failed', 'pending', 'unavailable'] as const;
    const problem = priority.find((status) => checks.some((check) => check.status === status));
    if (problem) return { eligibility: blocked(`checks_${problem}`), checks };
    if (!await github.mergeable(ctx.job, revision, policy.checks)) return { eligibility: blocked('branch_protection_blocked'), checks };
    return { eligibility: eligible({ action: 'merge', ...revision } satisfies MergeApproval), checks };
  }
  return {
    close: store.close,
    authorize(value?: string) {
      return value !== undefined && timingSafeEqual(hash(value), secretHash);
    },
    async view(id: number): Promise<PublicationView> {
      const ctx = context(id);
      const publication = store.get(id, 'publish');
      const merger = store.get(id, 'merge');
      const publish = publication ? blocked('already_attempted') :
        await publishEligibility(ctx).then(({ approval }) => eligible(approval), (error) => blocked(reason(error, 'github_unavailable')));
      const merge = merger ? { eligibility: blocked('already_attempted'), checks: merger.checks } :
        await mergeEligibility(ctx, publication).catch((error) => ({ eligibility: blocked(reason(error, 'github_unavailable')), checks: [] }));
      return { jobId: id, publish, merge: merge.eligibility, publication, merger, checks: merge.checks };
    },
    async execute(id: number, approval: PublicationApproval) {
      const ctx = context(id);
      if (store.get(id, approval.action)) throw new Error('already_attempted');
      let run: (operation: string) => Promise<string>;
      let checks: PublicationCheck[] = [];
      if (approval.action === 'publish') {
        const prepared = await publishEligibility(ctx);
        if (!sameRevision(approval, prepared.approval) || approval.patchSha256 !== prepared.approval.patchSha256) throw new Error('approval_mismatch');
        run = (operation) => github.publish(ctx.job, approval, prepared.changes, operation);
      } else {
        const prepared = await mergeEligibility(ctx, store.get(id, 'publish'));
        if (!prepared.eligibility.eligible) throw new Error(prepared.eligibility.error);
        if (!sameRevision(approval, prepared.eligibility.approval)) throw new Error('approval_mismatch');
        checks = prepared.checks;
        const { mergeMethod } = assertAuthorized(ctx).policy;
        if (!mergeMethod) throw new Error('merge_disabled');
        run = () => github.merge(ctx.job, approval, mergeMethod);
      }
      // Last PR read uses a fresh local snapshot and both approved SHAs, immediately before the mutation.
      const current = context(id);
      if (approval.action === 'publish' && (!current.job.current || current.job.status !== 'repaired' || current.job.runId !== ctx.job.runId)) {
        throw new Error('revision_stale');
      }
      await live(current, approval.headSha, approval);
      const operation = store.begin(current.job, approval, checks);
      let commit: string;
      try { commit = await run(operation.id); }
      catch (error) {
        const code = reason(error, 'github_write_uncertain');
        return store.finish(operation, code === 'github_write_rejected' ? 'rejected' : 'uncertain', null, publicationProblem(code));
      }
      return store.finish(operation, 'succeeded', commit, null);
    },
  };
}
