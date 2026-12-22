import type { TestResult } from './external-tests.ts';
import type { Diagnosis, Review, Role } from './external-worker.ts';
import type { Edit } from './external-policy.ts';
import type { Job, JobStatus, RepairReport, Repository } from './queue-contract.ts';
import type { SavedCheckpoint } from './recovery.ts';
import type { MorningBrief } from './shift-brief.ts';
import type { EventFields, ShiftConfig, ShiftState } from './shift-contract.ts';

import type { SonarEvidence } from './sonar-contract.ts';

export type { SonarEvidence, SonarFinding, SonarProject, SonarVerification } from './sonar-contract.ts';
export type { DeliveryAttempt, DeliveryRecord, DeliveryStatus, NotificationChannelStatus, ShiftNotificationView } from './notify-contract.ts';
export type { Job, JobStatus, MorningBrief, Repository, ShiftConfig, TestResult };
export type { PublicationApproval, PublicationCheck, PublicationEligibility, PublicationMutationFailure, PublicationOperation, PublicationProblem, PublicationView } from './publication-contract.ts';
export type { PolicyReadiness, ReadinessCheck } from './api-policies.ts';
export interface RegisterRepository { repository: string; policyId: string }
export interface ShiftView {
  persisted: ShiftState;
  process: 'running_here' | 'not_observed_here';
  stopRequested: boolean;
  budget: { modelRequestLimit: number; charged: number; observed: number; remaining: number; jobLimit: number; selected: number };
}
export interface ApiError { error: string }
/** `POST /repositories/:id/discover`: open PR count from GitHub and the repository's current queue rows afterwards. */
export interface DiscoveryResult { repository: string; open: number; jobs: Job[] }
export interface JobDetail {
  job: Job;
  report: Omit<RepairReport, 'repository'> | null;
  findings: { role: Role; attempt: number; output: Diagnosis | { edits: Edit[] } | Review; sonar?: SonarEvidence }[];
  baseline: TestResult[];
  validation: TestResult[];
  diffAvailable: boolean;
}
export interface CheckpointView {
  runId: string;
  workflowRunId: string;
  checkpoint: Pick<SavedCheckpoint['checkpoint'], 'id' | 'phase' | 'superstep' | 'createdAt' | 'completedNodeIds' | 'nextNodeIds'>;
  terminal?: SavedCheckpoint['terminal'];
}
export interface ExecutionEvent {
  schemaVersion: 1;
  timestamp: string;
  kind: string;
  shiftId: string | null;
  repository: string | null;
  repositoryId: number | null;
  jobId: number | null;
  prNumber: number | null;
  runId: string | null;
  data: EventFields;
}
