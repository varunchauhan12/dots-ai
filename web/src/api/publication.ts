/**
 * Human-approved publication and merge (in progress on the backend, by Tirion).
 *
 * PROVISIONAL: these types mirror src/publication-contract.ts as it exists in the working tree of
 * tywin/human-approved-publication, where it is not committed yet. When that file lands, replace the
 * declarations below with `export type { ... } from '../../../src/publication-contract.ts'` so the console
 * cannot drift from the contract.
 *
 * Planned routes:
 *   GET  /api/jobs/:id/publication            → PublicationView (read-only; the console uses this)
 *   POST /api/jobs/:id/publication/publish    → refused for browser requests (see below)
 *   POST /api/jobs/:id/publication/merge      → refused for browser requests
 *
 * The POST routes reject any request with an Origin or Sec-Fetch-Site header and require an operator
 * approval header that the console proxy never forwards. The console therefore never offers publish or
 * merge actions; it shows eligibility, the exact approval binding and the recorded outcome.
 */
import { request } from './client.ts';

export interface RevisionApproval { baseSha: string; headSha: string; baseRef: string; headRef: string }
export interface PublishApproval extends RevisionApproval { action: 'publish'; patchSha256: string }
export interface MergeApproval extends RevisionApproval { action: 'merge' }
export type PublicationApproval = PublishApproval | MergeApproval;
export type PublicationCode = 'publication_disabled' | 'approval_required' | 'invalid_approval' | 'approval_mismatch' |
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
  problem: PublicationProblem | null;
}
export interface PublicationCheck {
  kind: 'ci' | 'sonar';
  name: string;
  appId: number;
  status: 'passed' | 'failed' | 'pending' | 'unavailable' | 'stale';
}
export type PublicationEligibility<T extends PublicationApproval> = { eligible: true; approval: T } | ({ eligible: false } & PublicationProblem);
export interface PublicationView {
  jobId: number;
  publish: PublicationEligibility<PublishApproval>;
  merge: PublicationEligibility<MergeApproval>;
  publication: PublicationOperation | null;
  merger: PublicationOperation | null;
  checks: PublicationCheck[];
}

export const publicationPath = (jobId: number) => `/api/jobs/${encodeURIComponent(String(jobId))}/publication`;

export async function publicationView(jobId: number): Promise<PublicationView> {
  return (await request(publicationPath(jobId))).json() as Promise<PublicationView>;
}

/** Hex SHA-256 of the exact patch text, matching the backend's `createHash('sha256').update(patch)`. */
export async function patchSha256(patch: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(patch));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
