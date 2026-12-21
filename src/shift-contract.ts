import type { Job } from './queue-contract.ts';

export interface AuthorizedPullRequest {
  repository: string;
  number: number;
  baseSha: string;
  headSha: string;
}

export interface ShiftConfig {
  repositories: string[];
  authorizedPullRequests?: AuthorizedPullRequest[];
  durationSeconds: number;
  discoverySeconds: number;
  jobTimeoutSeconds: number;
  maxJobs: number;
  maxRetries: number;
  maxModelRequests: number;
}

export type ShiftPhase = 'executing' | 'idle';
export interface ShiftJob {
  job: Job;
  attempts: number;
  outcome?: string;
  settled: boolean;
}

export interface ShiftState {
  id: string;
  config: ShiftConfig;
  startedAt: number;
  deadline: number;
  nextDiscovery: number;
  lastSeen: number;
  phase: ShiftPhase;
  executionMs: number;
  idleMs: number;
  downtimeMs: number;
  reservedRequests: number;
  observedRequests: number;
  unobservedAttempts: number;
  jobs: ShiftJob[];
  discovered: Job[];
  endedAt?: number;
  reason?: string;
}

export type EventFields = Record<string, string | number | null>;
export interface ShiftEvent {
  schemaVersion: 1;
  id: string;
  timestamp: string;
  shiftId: string;
  kind: string;
  repository: string | null;
  repositoryId: number | null;
  jobId: number | null;
  prNumber: number | null;
  runId: string | null;
  data: EventFields;
}

export interface WorkflowControls {
  shiftId: string;
  signal: AbortSignal;
  maxRetries: number;
  reserve(requests: number): { cap: number; observed(steps: number): void };
  event(kind: string, fields: EventFields): void;
}
