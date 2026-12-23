import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CheckpointView, JobDetail } from './api-contract.ts';
import type { TestResult } from './external-tests.ts';
import type { Job, RepairReport } from './queue-contract.ts';
import type { SavedCheckpoint } from './recovery.ts';
import { validRunId } from './recovery.ts';
import type { ShiftState } from './shift-contract.ts';

export const shiftIdPattern = /^shift-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxArtifactBytes = 16 * 1024 * 1024;

export function openArtifact(path: string) {
  try {
    if (realpathSync(dirname(path)) !== dirname(path)) throw new Error('artifact_not_found');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('artifact_not_found');
      return { fd, size: stat.size };
    } catch (error) { closeSync(fd); throw error; }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP' || code === 'ENOTDIR' || (error instanceof Error && error.message === 'artifact_not_found')) return null;
    throw error;
  }
}

/** Reads a regular, unlinked-elsewhere file (no symlinks or hard links) up to the artifact size limit. */
export function binaryArtifact(path: string) {
  const file = openArtifact(path);
  if (!file) return null;
  try {
    if (file.size > maxArtifactBytes) throw new Error('artifact_too_large');
    const bytes = Buffer.alloc(file.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(file.fd, bytes, offset, bytes.length - offset, offset);
      if (read === 0) break;
      offset += read;
    }
    return bytes.subarray(0, offset);
  } finally { closeSync(file.fd); }
}

export function artifact(path: string) {
  return binaryArtifact(path)?.toString('utf8') ?? null;
}

export function jsonArtifact<T>(path: string): T | null {
  const content = artifact(path);
  return content === null ? null : JSON.parse(content) as T;
}

export function runDirectory(root: string, job: Job) {
  return job.runId && validRunId(job.runId) ? join(root, '.tywin', job.runId) : null;
}

export function shiftDirectory(root: string, id: string) {
  if (!shiftIdPattern.test(id)) throw new Error('invalid_shift_id');
  return join(root, '.tywin', 'shifts', id);
}

export function shiftState(root: string, id: string) {
  const state = jsonArtifact<ShiftState>(join(shiftDirectory(root, id), 'state.json'));
  if (!state || state.id !== id) throw new Error('shift_not_found');
  return state;
}

export function shiftHistory(root: string) {
  const directory = join(root, '.tywin', 'shifts');
  try {
    if (realpathSync(directory) !== directory) return [];
    return readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory() && shiftIdPattern.test(entry.name))
      .flatMap(({ name }) => {
        const state = jsonArtifact<ShiftState>(join(directory, name, 'state.json'));
        return state?.id === name ? [state] : [];
      }).sort((a, b) => b.startedAt - a.startedAt);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function repairReport(directory: string, job: Job) {
  const report = jsonArtifact<RepairReport>(join(directory, 'report.json'));
  if (!report || report.runId !== job.runId || report.commit !== job.headSha || report.job?.jobId !== job.id || report.job.headSha !== job.headSha ||
      report.job.baseSha !== job.baseSha || report.job.repositoryId !== job.repositoryId || report.job.prNumber !== job.number) return null;
  const { repository: _localPath, ...view } = report;
  return view;
}

export function verifiedDiff(root: string, job: Job) {
  const directory = runDirectory(root, job);
  if (!directory || !job.current || job.status !== 'repaired') return null;
  const report = repairReport(directory, job);
  return report?.status === 'succeeded' && report.outcome === 'repair_validated' && report.diff === 'repair.diff'
    ? artifact(join(directory, 'repair.diff')) : null;
}

export function jobDetail(root: string, job: Job): JobDetail {
  const directory = runDirectory(root, job);
  const report = directory ? repairReport(directory, job) : null;
  const tests = (stage: string) => directory ? jsonArtifact<{ results: TestResult[] }>(join(directory, `${stage}-tests.json`))?.results ?? [] : [];
  const findings = directory ? (['investigator', 'repair_engineer', 'reviewer'] as const).flatMap((role) => {
    const record = jsonArtifact<JobDetail['findings'][number] & { runId: string }>(join(directory, `handoff-${role}.json`));
    return record?.role === role && record.runId === job.runId ? [{ role, attempt: record.attempt, output: record.output, ...(record.sonar ? { sonar: record.sonar } : {}) }] : [];
  }) : [];
  return { job, report, findings, baseline: report?.baseline ?? tests('baseline'), validation: report?.validation ?? tests('validation'),
    diffAvailable: verifiedDiff(root, job) !== null };
}

export function checkpoints(root: string, job: Job): CheckpointView[] {
  const directory = runDirectory(root, job);
  if (!directory) return [];
  const rows = (artifact(join(directory, 'checkpoints.jsonl')) ?? '').split('\n');
  const latest = jsonArtifact<SavedCheckpoint>(join(directory, 'checkpoint.json'));
  const history = new Map<string, CheckpointView>();
  for (const row of [...rows, ...(latest ? [JSON.stringify(latest)] : [])]) {
    try {
      const { runId, workflowRunId, terminal, checkpoint } = JSON.parse(row) as SavedCheckpoint;
      if (runId !== job.runId || !checkpoint?.id) continue;
      const { id, phase, superstep, createdAt, completedNodeIds, nextNodeIds } = checkpoint;
      history.set(`${workflowRunId}:${id}`, { runId, workflowRunId, terminal, checkpoint: { id, phase, superstep, createdAt, completedNodeIds, nextNodeIds } });
    } catch { /* A partial history record is not a checkpoint. */ }
  }
  return [...history.values()];
}

export function stopRequested(directory: string) {
  try { return lstatSync(join(directory, 'stop')).isFile(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
