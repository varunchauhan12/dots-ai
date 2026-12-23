/**
 * Types for the Tywin local API, imported (type-only) from the backend contracts so the
 * console cannot drift from them. See docs/local-api.md. Nothing here is a runtime import.
 */
export type {
  CheckpointView,
  ExecutionEvent,
  Job,
  JobDetail,
  JobStatus,
  MorningBrief,
  RegisterRepository,
  Repository,
  ShiftConfig,
  ShiftView,
  TestResult,
  SonarEvidence,
  SonarFinding,
  SonarProject,
  SonarVerification,
  DeliveryAttempt,
  DiscoveryResult,
  PolicyReadiness,
  OnboardingApproval,
  OnboardingProposal,
  OnboardingResult,
  OnboardingStatus,
  ReadinessCheck,
  DeliveryRecord,
  DeliveryStatus,
  NotificationChannelStatus,
  PublicationApproval,
  PublicationCheck,
  PublicationEligibility,
  PublicationMutationFailure,
  PublicationOperation,
  PublicationProblem,
  PublicationView,
  PublishHandoff,
  ReportView,
  ShiftNotificationView,
} from '../../../src/api-contract.ts';
export type { AuthorizedPullRequest, ShiftJob, ShiftState } from '../../../src/shift-contract.ts';
export type { Diagnosis, Review, Role } from '../../../src/external-worker.ts';
export type { Edit } from '../../../src/external-policy.ts';

import type { JobStatus } from '../../../src/api-contract.ts';

export const JOB_STATUSES: readonly JobStatus[] = [
  'queued', 'running', 'healthy', 'repaired', 'rejected', 'failed', 'interrupted', 'needs_human_review',
];

/** Mirrors the backend limits in src/shift-state.ts (shiftConfig). */
export const SHIFT_LIMITS = {
  durationSeconds: [1, 86_400],
  discoverySeconds: [1, 3_600],
  jobTimeoutSeconds: [1, 3_600],
  maxJobs: [1, 100],
  maxRetries: [0, 3],
  maxModelRequests: [0, 1_000],
} as const;

/** Mirrors src/github.ts (repositoryName) and src/api.ts (policyIdPattern). */
export const REPOSITORY_PATTERN = /^[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/;
export const POLICY_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
