/** Operator approval binds the exact PR revision, branch names and reviewed artifact. */
export interface RevisionApproval {
  baseSha: string;
  headSha: string;
  baseRef: string;
  headRef: string;
}
export interface PublishApproval extends RevisionApproval {
  action: 'publish';
  patchSha256: string;
}
/** Non-secret review snapshot, never an authorization credential. */
export interface PublishHandoff {
  version: 1;
  jobId: number;
  repository: string;
  repositoryId: number;
  prNumber: number;
  runId: string;
  approval: PublishApproval;
}
export interface MergeApproval extends RevisionApproval {
  action: 'merge';
}
export type PublicationApproval = PublishApproval | MergeApproval;
export type PublicationCode = 'publication_disabled' | 'merge_disabled' | 'approval_required' | 'invalid_approval' | 'approval_mismatch' |
  'repair_not_verified' | 'repair_artifact_invalid' | 'revision_stale' | 'repository_not_authorized' | 'already_attempted' |
  'checks_pending' | 'checks_failed' | 'checks_unavailable' | 'checks_stale' | 'branch_protection_blocked' |
  'publication_not_confirmed' | 'github_unavailable' | 'github_write_rejected' | 'github_write_uncertain';
export interface PublicationProblem { error: PublicationCode; message: string }
export interface PublicationOperation {
  id: string;
  action: PublicationApproval['action'];
  state: 'submitted' | 'succeeded' | 'rejected' | 'uncertain';
  requestedAt: string;
  finishedAt: string | null;
  approval: PublicationApproval;
  commitSha: string | null;
  /** Evidence checked before merge submission; the SHA is in approval.headSha. */
  checks: PublicationCheck[];
  problem: PublicationProblem | null;
}
export interface PublicationCheck {
  kind: 'ci' | 'sonar';
  name: string;
  appId: number;
  status: 'passed' | 'failed' | 'pending' | 'unavailable' | 'stale';
}
export type PublicationEligibility<T extends PublicationApproval> = { eligible: true; approval: T } |
  ({ eligible: false } & PublicationProblem);
export interface PublicationMutationFailure extends PublicationProblem { operation?: PublicationOperation }
export interface PublicationView {
  jobId: number;
  publish: PublicationEligibility<PublishApproval>;
  merge: PublicationEligibility<MergeApproval>;
  publication: PublicationOperation | null;
  merger: PublicationOperation | null;
  checks: PublicationCheck[];
}
