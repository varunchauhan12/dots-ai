/**
 * Exact pull request revision authorization for a shift (ShiftConfig.authorizedPullRequests).
 *
 * The scheduler only repairs a discovered PR whose repository, number, base SHA and head SHA all match
 * an entry (src/shift-state.ts revisionRejection). An empty list is monitoring-only. Omitting the field
 * authorizes any same-repository revision the scheduler discovers, including commits pushed later.
 */
import type { AuthorizedPullRequest, Job } from '../api/types.ts';

/** Mirrors src/github.ts (commitSha). */
export const COMMIT_SHA = /^[a-f0-9]{40}$/;

export type AuthorizationMode = 'pinned' | 'unpinned';

export interface RevisionCandidate {
  key: string;
  job: Job;
  /** Why the scheduler would reject this revision even if it were authorized, or null. */
  blocked: string | null;
}

export const revisionKey = (repository: string, number: number) => `${repository}#${number}`;

/**
 * Current PR revisions in the selected repositories, as recorded by the last queue reconciliation.
 * Fork heads are listed but blocked: the scheduler rejects them as `untrusted_pr_head`. Revisions that already
 * have an outcome are listed but blocked too, because a new shift only runs `queued` revisions.
 */
export function revisionCandidates(jobs: readonly Job[], repositories: readonly string[]): RevisionCandidate[] {
  const selected = new Set(repositories);
  return jobs
    .filter((job) => job.current && selected.has(job.repository))
    .sort((a, b) => a.repository.localeCompare(b.repository) || a.number - b.number)
    .map((job) => ({
      key: revisionKey(job.repository, job.number),
      job,
      blocked: job.headRepositoryId !== job.repositoryId ? 'untrusted_pr_head'
        : !COMMIT_SHA.test(job.baseSha) || !COMMIT_SHA.test(job.headSha) ? 'invalid_revision'
        // The scheduler only selects `queued` revisions (src/shift.ts). A processed revision is never run again.
        : job.status !== 'queued' ? 'already_processed' : null,
    }));
}

/** Builds the exact entries the API expects. Only eligible candidates in selected repositories are included. */
export function authorizedPullRequests(candidates: readonly RevisionCandidate[], chosen: ReadonlySet<string>): AuthorizedPullRequest[] {
  return candidates
    .filter((candidate) => candidate.blocked === null && chosen.has(candidate.key))
    .map(({ job }) => ({ repository: job.repository, number: job.number, baseSha: job.baseSha, headSha: job.headSha }));
}

export const REJECTION_LABELS: Record<string, string> = {
  pr_not_authorized: 'not in this shift\'s authorized list',
  pr_revision_changed: 'base or head changed since it was authorized',
  untrusted_pr_head: 'head is not in the same repository',
  invalid_revision: 'revision SHAs are not full commit IDs',
  already_processed: 'already processed; a new shift only runs queued revisions',
};
