/**
 * Browser client for the Tywin API. All calls go to the same-origin loopback proxy
 * (/api/*), which injects the bearer token server-side. This file never handles a token.
 */
import type {
  CheckpointView,
  DiscoveryResult,
  PolicyReadiness,
  OnboardingApproval,
  OnboardingProposal,
  OnboardingResult,
  OnboardingStatus,
  ExecutionEvent,
  Job,
  JobDetail,
  JobStatus,
  MorningBrief,
  NotificationChannelStatus,
  PublicationView,
  ReportView,
  Repository,
  ShiftConfig,
  ShiftNotificationView,
  ShiftView,
} from './types.ts';

export const CONSOLE_HEADER = 'X-Tywin-Console';

export type FailureKind =
  | 'proxy_offline' // The console server itself did not answer.
  | 'backend_offline' // The proxy answered but the Tywin API did not.
  | 'unauthorized' // The Tywin API rejected the proxy's token.
  | 'forbidden' // The proxy refused the request (Host/Origin/CSRF checks).
  | 'not_found'
  | 'conflict'
  | 'invalid'
  | 'rate_limited'
  | 'upstream' // GitHub lookup failed (502 from the API).
  | 'server';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly kind: FailureKind;

  constructor(status: number, code: string) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.kind = classify(status, code);
  }
}

function classify(status: number, code: string): FailureKind {
  if (status === 0) return 'proxy_offline';
  if (code === 'backend_unreachable' || code === 'backend_timeout') return 'backend_offline';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 413 || status === 422) return 'invalid';
  if (status === 502) return 'upstream';
  return 'server';
}

type Listener = (outcome: { ok: true } | { ok: false; error: ApiError }) => void;
const listeners = new Set<Listener>();

/** Lets the connection monitor observe every request outcome without coupling to callers. */
export function onRequestOutcome(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function report(outcome: Parameters<Listener>[0]) {
  for (const listener of listeners) listener(outcome);
}

export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(CONSOLE_HEADER, '1');
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, credentials: 'same-origin', cache: 'no-store' });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    const failure = new ApiError(0, 'network_error');
    report({ ok: false, error: failure });
    throw failure;
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const code = typeof body?.error === 'string' ? body.error : `http_${response.status}`;
    const failure = new ApiError(response.status, code);
    report({ ok: false, error: failure });
    throw failure;
  }
  report({ ok: true });
  return response;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json() as Promise<T>;
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return json<T>(path, {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  });
}

const id = (value: number | string) => encodeURIComponent(String(value));

export function jobsQuery(filter: { repository?: string; status?: JobStatus } = {}): string {
  const params = new URLSearchParams();
  if (filter.repository) params.set('repository', filter.repository);
  if (filter.status) params.set('status', filter.status);
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function briefPath(shiftId: string, options: { repository?: string; format?: 'json' | 'md'; download?: boolean } = {}) {
  const params = new URLSearchParams();
  if (options.repository) params.set('repository', options.repository);
  if (options.format) params.set('format', options.format);
  if (options.download) params.set('download', '1');
  const text = params.toString();
  return `/api/shifts/${id(shiftId)}/brief${text ? `?${text}` : ''}`;
}

/** Authenticated PDF download through the console proxy; the browser never sees a file path or token. */
export function reportPath(shiftId: string, kind: 'executive' | 'engineering') {
  return `/api/shifts/${id(shiftId)}/reports/${kind}`;
}

export const api = {
  repositories: () => json<Repository[]>('/api/repositories'),
  /** Operator-approved policy aliases with readiness checks. Read-only; the browser never supplies a path. */
  policies: () => json<PolicyReadiness[]>('/api/policies'),
  onboardingStatus: () => json<OnboardingStatus>('/api/onboarding'),
  /** The server clones into its own managed directory; only a GitHub identifier is sent. */
  inspectRepository: (repository: string) => post<OnboardingProposal>('/api/onboarding/inspect', { repository }),
  approveRepository: (approval: OnboardingApproval) => post<OnboardingResult>('/api/onboarding/approve', approval),
  repository: (repositoryId: number) => json<Repository>(`/api/repositories/${id(repositoryId)}`),
  registerRepository: (repository: string, policyId: string) => post<Repository>('/api/repositories', { repository, policyId }),
  setRepositoryEnabled: (repositoryId: number, enabled: boolean) =>
    post<Repository>(`/api/repositories/${id(repositoryId)}/${enabled ? 'enable' : 'pause'}`),
  repositoryPullRequests: (repositoryId: number) => json<Job[]>(`/api/repositories/${id(repositoryId)}/prs`),
  /** Read-only GitHub reconciliation of open PRs. Runs no job and makes no model call. */
  discoverRepository: (repositoryId: number) => post<DiscoveryResult>(`/api/repositories/${id(repositoryId)}/discover`),

  jobs: (filter: { repository?: string; status?: JobStatus } = {}) => json<Job[]>(`/api/jobs${jobsQuery(filter)}`),
  job: (jobId: number) => json<JobDetail>(`/api/jobs/${id(jobId)}`),
  publication: (jobId: number) => json<PublicationView>(`/api/jobs/${id(jobId)}/publication`),
  jobDiff: async (jobId: number) => (await request(`/api/jobs/${id(jobId)}/diff`, { headers: { Accept: 'text/plain' } })).text(),
  jobCheckpoints: (jobId: number) => json<CheckpointView[]>(`/api/jobs/${id(jobId)}/checkpoints`),
  jobRecovery: (jobId: number) => json<ExecutionEvent[]>(`/api/jobs/${id(jobId)}/recovery`),

  shifts: () => json<ShiftView[]>('/api/shifts'),
  shift: (shiftId: string) => json<ShiftView>(`/api/shifts/${id(shiftId)}`),
  startShift: (config: ShiftConfig) => post<ShiftView>('/api/shifts', config),
  stopShift: (shiftId: string) => post<ShiftView>(`/api/shifts/${id(shiftId)}/stop`),
  resumeShift: (shiftId: string) => post<ShiftView>(`/api/shifts/${id(shiftId)}/resume`),
  shiftRecovery: (shiftId: string) => json<ExecutionEvent[]>(`/api/shifts/${id(shiftId)}/recovery`),
  brief: (shiftId: string, repository?: string) => json<MorningBrief>(briefPath(shiftId, { repository })),
  reports: (shiftId: string) => json<ReportView>(`/api/shifts/${id(shiftId)}/reports`),
  /** Re-renders the PDFs from persisted evidence. Never re-sends a notification or edits the brief. */
  generateReports: (shiftId: string) => post<ReportView>(`/api/shifts/${id(shiftId)}/reports`),
  shiftNotifications: (shiftId: string) => json<ShiftNotificationView>(`/api/shifts/${id(shiftId)}/notifications`),

  /** Configuration status only. Destinations are configured in the backend environment, never here. */
  notifications: () => json<NotificationChannelStatus[]>('/api/notifications'),
};

export const streamPaths = {
  shift: (shiftId: string) => `/api/shifts/${id(shiftId)}/events`,
  job: (jobId: number) => `/api/jobs/${id(jobId)}/events`,
};

export interface ConsoleStatus {
  upstream: string;
  state: 'online' | 'unauthorized' | 'unreachable';
  latencyMs: number | null;
  checkedAt: string;
}

/** Proxy-local status probe; reports reachability and token acceptance, never the token. */
export async function consoleStatus(signal?: AbortSignal): Promise<ConsoleStatus> {
  const response = await fetch('/console/status', { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
  if (!response.ok) throw new ApiError(response.status, `http_${response.status}`);
  return response.json() as Promise<ConsoleStatus>;
}
