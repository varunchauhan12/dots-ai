import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifact, jsonArtifact, runDirectory, verifiedDiff } from './api-artifacts.ts';
import { authorize, gitDiff, githubOrigin, snapshotCommit } from './external-git.ts';
import { editablePath, parseEdits, parsePolicy } from './external-policy.ts';
import type { Policy } from './external-policy.ts';
import { applyEdits } from './external-workspace.ts';
import type { Job, JobContext, RepairReport, Repository } from './queue-contract.ts';
import type { SavedCheckpoint } from './recovery.ts';

export type FileChange = { path: string; contents: string };
const invalid = () => new Error('repair_artifact_invalid');

function matches(job: Job, context?: JobContext) {
  return context?.jobId === job.id && context.repositoryId === job.repositoryId && context.githubRepository === job.repository &&
    context.prNumber === job.number && context.baseSha === job.baseSha && context.headSha === job.headSha;
}

function assertTestEvidence(report: RepairReport, pinned: Policy) {
  if (report.baseline.length !== pinned.tests.length || report.validation.length !== pinned.tests.length ||
      !report.baseline.some((test) => test.status === 'failed')) throw invalid();
  for (const [index, script] of pinned.tests.entries()) {
    const before = report.baseline[index];
    const after = report.validation[index];
    if (before?.script !== script || after?.script !== script || !['passed', 'failed'].includes(before.status) ||
        after.status !== 'passed' || after.exitCode !== 0 || after.failed !== 0 || !Number.isSafeInteger(after.total) ||
        after.total < 1 || before.total !== after.total || !before.inventory || before.inventory !== after.inventory) throw invalid();
  }
}

/** Recreate the approved file bytes and canonical diff without running checkout code or using Git index filters. */
export function verifyPublicationArtifact(root: string, job: Job, repository: Repository) {
  const directory = runDirectory(root, job);
  if (!directory || job.status !== 'repaired' || job.outcome !== 'repair_validated') throw new Error('repair_not_verified');
  if (!job.current) throw new Error('revision_stale');
  const patch = verifiedDiff(root, job);
  if (!patch?.length || patch.length > 64_000) throw invalid();
  const report = jsonArtifact<RepairReport>(join(directory, 'report.json'));
  const external = jsonArtifact<Policy & { workflowVersion?: number; commit: string; job?: JobContext }>(join(directory, 'external.json'));
  const saved = jsonArtifact<SavedCheckpoint & JobContext>(join(directory, 'checkpoint.json'));
  const manifest = jsonArtifact<{ version: number; runId: string; originalWorkflowRunId: string }>(join(directory, 'run.json'));
  if (!report || !external || !saved || !manifest || manifest.version !== 2 || manifest.runId !== job.runId ||
      !manifest.originalWorkflowRunId || manifest.originalWorkflowRunId !== report.originalWorkflowRunId ||
      !saved.workflowRunId || saved.runId !== job.runId || // Omega may use a new workflow ID on resume.
      !matches(job, report.job) || !matches(job, external.job) || !matches(job, saved) ||
      external.workflowVersion !== 2 || external.commit !== job.headSha || external.revision !== job.headSha ||
      saved.checkpoint.phase !== 'finished' || saved.terminal?.status !== 'succeeded' || saved.terminal.outcome !== 'repair_validated') throw invalid();
  const { workflowVersion: _version, commit: _commit, job: _context, ...storedPolicy } = external;
  const pinned = parsePolicy(storedPolicy, root);
  assertTestEvidence(report, pinned);
  const current = authorize({ ...repository.policy, revision: job.headSha }, join(root, '.tywin'));
  if (current.commit !== job.headSha || current.repository !== pinned.repository || current.repository !== report.repository ||
      githubOrigin(current.repository) !== repository.name || pinned.tests.join('\0') !== current.tests.join('\0')) throw invalid();
  const graph = saved.checkpoint.state as { nodes?: {
    repair?: { content?: { edits?: unknown } }; enforce?: { content?: { patch?: string } };
    review?: { content?: { verdict?: string } }; validate?: { content?: { outcome?: string } };
  } };
  const nodes = graph?.nodes;
  if (nodes?.enforce?.content?.patch !== patch || nodes.review?.content?.verdict !== 'approve' ||
      nodes.validate?.content?.outcome !== 'repair_validated' || artifact(join(directory, 'repair.diff')) !== patch) throw invalid();
  const edits = parseEdits(nodes.repair?.content?.edits);
  const scratch = mkdtempSync(join(tmpdir(), 'tywin-publication-'));
  try {
    const before = join(scratch, 'before');
    const after = join(scratch, 'after');
    mkdirSync(before); mkdirSync(after);
    snapshotCommit(current, before);
    const tracked = snapshotCommit(current, after);
    // GitHub's file replacement API does not accept an explicit mode; publish regular non-executable files only.
    if (edits.some(({ path }) => !editablePath(pinned, path) || !tracked.some((file) => file.path === path && file.mode === 0o644))) throw invalid();
    const paths = applyEdits(current, after, tracked, edits);
    if (gitDiff(scratch, paths) !== patch) throw invalid();
    const changes: FileChange[] = paths.map((path) => ({ path, contents: readFileSync(join(after, path)).toString('base64') }));
    return { patchSha256: createHash('sha256').update(patch).digest('hex'), changes };
  } finally { rmSync(scratch, { force: true, recursive: true }); }
}
