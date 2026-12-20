import type { Policy } from './external-policy.ts';
import type { Role } from './external-worker.ts';
import type { SavedCheckpoint } from './recovery.ts';
import type { repairRepository } from './external.ts';

export interface Repository {
  id: number;
  name: string;
  enabled: boolean;
  policy: Omit<Policy, 'revision'>;
}

export interface PullRequest {
  repositoryId: number;
  number: number;
  title: string;
  baseSha: string;
  headSha: string;
  headRepositoryId: number | null;
}

export type JobStatus = 'queued' | 'running' | 'healthy' | 'repaired' | 'rejected' | 'failed' | 'interrupted' | 'needs_human_review';
export interface Job extends PullRequest {
  id: number;
  repository: string;
  status: JobStatus;
  current: boolean;
  runId: string | null;
  outcome: string | null;
  updatedAt: string;
}

export interface JobContext {
  shiftId?: string;
  jobId: number;
  repositoryId: number;
  githubRepository: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
}

export interface SpecialistEvent extends JobContext {
  schemaVersion: 1;
  timestamp: string;
  runId: string;
  kind: 'agent.attempt.started' | 'agent.attempt.finished';
  role: Role;
  attempt: number;
  status?: 'succeeded' | 'invalid_output' | 'failed';
  artifact?: string;
}

export type JobCheckpoint = SavedCheckpoint & JobContext;
export type RepairReport = Omit<Awaited<ReturnType<typeof repairRepository>>, 'runDir'>;
