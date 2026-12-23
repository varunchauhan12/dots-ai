import { createHash, timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { artifact, binaryArtifact, checkpoints, jobDetail, jsonArtifact, runDirectory, shiftDirectory, shiftHistory, shiftState, stopRequested, verifiedDiff } from './api-artifacts.ts';
import type { RegisterRepository, ReportView, ShiftView } from './api-contract.ts';
import { eventStream, eventView, recoveryHistory } from './api-events.ts';
import { policyReadiness } from './api-policies.ts';
import { ONBOARDING_DEFAULTS, ONBOARDING_LIMITS } from './onboarding.ts';
import type { Onboarding } from './onboarding.ts';
import { repositoryName } from './github.ts';
import type { Job, JobStatus } from './queue-contract.ts';
import { renderBrief } from './shift-brief.ts';
import { NOTIFICATIONS_FILE, notificationStatus, notificationView } from './notify.ts';
import type { NotificationChannelStatus, ShiftNotifications } from './notify-contract.ts';
import type { MorningBrief } from './shift-brief.ts';
import { parsePublicationApproval, publicationProblem } from './publication.ts';
import type { createPublication } from './publication.ts';
import type { PublicationCode } from './publication-contract.ts';
import { shiftConfig } from './shift-state.ts';
import { REPORT_FILES, readReportStatus, reportKind, writeReports } from './reports.ts';
import type { ReportStatus } from './reports.ts';
import type { createShift } from './shift.ts';
import type { createQueue } from './queue.ts';
import type { ShiftState } from './shift-contract.ts';

export const policyIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const jobStatuses: readonly JobStatus[] = ['queued', 'running', 'healthy', 'repaired', 'rejected', 'failed', 'interrupted', 'needs_human_review'];
const digest = (token: string) => createHash('sha256').update(token).digest();

export function validateApiToken(value: string) {
  if (!/^[A-Za-z0-9_~+./=-]{32,256}$/.test(value)) throw new Error('invalid_api_token');
}

function numberId(value: string, error: string) {
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error(error);
  return Number(value);
}

const badRequests = new Set(['invalid_repository_input', 'unsupported_repository_url', 'repository_url_has_credentials', 'unsupported_repository_host',
  'invalid_onboarding_approval', 'invalid_json', 'invalid_job_id', 'invalid_repository_id', 'invalid_job_status', 'invalid_shift_id',
  'invalid_shift_config', 'invalid_shift_repositories', 'invalid_shift_limits', 'invalid_shift_authorized_pull_requests', 'invalid_registration', 'invalid_github_repository',
  'invalid_event_cursor', 'invalid_brief_format', 'invalid_report_kind']);
const conflicts = new Set(['onboarding_revision_changed', 'onboarding_not_inspected', 'managed_checkout_conflict', 'queue_busy', 'repository_paused', 'shift_scheduler_busy', 'repository_already_registered', 'shift_already_ended', 'event_cursor_expired', 'shift_not_ended']);
const onboardingProblems = new Set(['package_json_missing', 'package_json_invalid', 'unsupported_package_manager', 'lockfile_missing',
  'unsupported_lockfile_version', 'unsupported_dependency_source', 'test_script_missing', 'unsupported_test_runner', 'no_editable_sources',
  'unsupported_git_entry', 'unsupported_tree_size', 'revision_unavailable', 'package_json_not_at_root', 'unsafe_tracked_path', 'vitest_not_locked']);
const invalidPolicies = new Set([...onboardingProblems, 'invalid_external_policy', 'invalid_sonar_project', 'invalid_model_limits', 'invalid_test_timeout', 'authorization_must_name_git_root',
  'unauthorized_repository', 'github_origin_mismatch', 'unsupported_github_origin', 'git_command_failed', 'invalid_commit', 'shift_repository_not_registered']);
const missing = new Set(['repository_not_found_or_private', 'repository_not_accessible', 'not_found', 'job_not_found', 'repository_not_found', 'shift_not_found', 'artifact_not_found', 'policy_not_found', 'report_not_generated']);

const approvalResponses = {
  publication_disabled: 503, merge_disabled: 403, approval_required: 403, invalid_approval: 400, approval_mismatch: 409,
  repair_not_verified: 422, repair_artifact_invalid: 422, revision_stale: 409, repository_not_authorized: 403,
  already_attempted: 409, checks_pending: 409, checks_failed: 409, checks_unavailable: 409, checks_stale: 409,
  branch_protection_blocked: 409, publication_not_confirmed: 409, github_unavailable: 502,
  github_write_rejected: 502, github_write_uncertain: 502,
} as const;

function failure(error: Error) {
  const code = error.message;
  if (badRequests.has(code)) return [code, 400] as const;
  if (missing.has(code)) return [code, 404] as const;
  if (conflicts.has(code)) return [code, 409] as const;
  if (invalidPolicies.has(code)) return [code, 422] as const;
  if (code === 'artifact_too_large') return [code, 413] as const;
  if (code === 'onboarding_disabled') return [code, 503] as const;
  if (code === 'repository_clone_failed' || code === 'repository_fetch_failed') return [code, 502] as const;
  if (code === 'too_many_event_streams') return [code, 429] as const;
  if (/^github_(?:http_\d{3}|repository_identity_mismatch)$/.test(code) || code === 'discovery_failed') return [code, 502] as const;
  return ['internal_error', 500] as const;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_json');
  return value as Record<string, unknown>;
}

export function createApi(options: {
  root: string;
  token: string;
  policies: ReadonlyMap<string, string>;
  /** `discover` is optional so read-only embeddings can omit GitHub access; the API server always provides it. */
  queue: Pick<ReturnType<typeof createQueue>, 'status' | 'register' | 'setEnabled'> & Partial<Pick<ReturnType<typeof createQueue>, 'discover'>>;
  shift: Pick<ReturnType<typeof createShift>, 'start' | 'resume' | 'stop'>;
  pollMs?: number;
  publication?: Pick<ReturnType<typeof createPublication>, 'view' | 'execute' | 'authorize'>;
  /** Frontend-guided onboarding into the operator-authorized managed directory. Absent = disabled. */
  onboarding?: Pick<Onboarding, 'policies' | 'inspect' | 'approve' | 'managed'> & { credentials: boolean };
  /** Configuration status only; destinations and credentials never reach this layer. */
  notifications?: NotificationChannelStatus[];
  /** Renders the Morning Report PDFs into the shift directory. Injected by tests. */
  reports?: (root: string, shiftId: string) => Promise<ReportStatus>;
}) {
  const { token, queue, shift, publication, onboarding } = options;
  /** Operator registry aliases win over generated ones; generated policies are re-read so approvals need no restart. */
  const policies = () => new Map([...(onboarding?.policies() ?? []), ...options.policies]);
  const notifications = options.notifications ?? notificationStatus();
  validateApiToken(token);
  const root = realpathSync(options.root);
  const tokenHash = digest(token);
  const active = new Set<string>();
  let streams = 0;
  const api = new Hono();
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: 'origin_not_allowed' }, 403);
    const authorization = c.req.header('authorization');
    if (!authorization?.startsWith('Bearer ') || !timingSafeEqual(digest(authorization.slice(7)), tokenHash)) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized' }, 401);
    }
    if (c.req.method === 'HEAD' && c.req.path.endsWith('/events')) return c.body(null, 405);
    return next();
  });
  api.use('*', bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ error: 'body_too_large' }, 413) }));
  api.onError((error, c) => {
    if (Object.hasOwn(approvalResponses, error.message)) {
      const code = error.message as PublicationCode;
      return c.json(publicationProblem(code), approvalResponses[code]);
    }
    const [code, status] = failure(error);
    return c.json({ error: code }, status);
  });
  api.notFound((c) => c.json({ error: 'not_found' }, 404));

  async function parseBody(request: Request) {
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new Error('invalid_json');
    try { return object(await request.json()); } catch { throw new Error('invalid_json'); }
  }
  async function repo(id: string) {
    const key = numberId(id, 'invalid_repository_id');
    const data = await queue.status();
    const repository = data.repositories.find((value) => value.id === key);
    if (!repository) throw new Error('repository_not_found');
    return { repository, jobs: data.jobs.filter((job) => job.repositoryId === key) };
  }
  async function job(id: string) {
    const key = numberId(id, 'invalid_job_id');
    const row = (await queue.status()).jobs.find((value) => value.id === key);
    if (!row) throw new Error('job_not_found');
    return row;
  }
  function view(state: ShiftState): ShiftView {
    return { persisted: state, process: active.has(state.id) ? 'running_here' : 'not_observed_here',
      stopRequested: stopRequested(shiftDirectory(root, state.id)), budget: {
        modelRequestLimit: state.config.maxModelRequests, charged: state.reservedRequests, observed: state.observedRequests,
        remaining: Math.max(0, state.config.maxModelRequests - state.reservedRequests), jobLimit: state.config.maxJobs, selected: state.jobs.length,
      } };
  }
  function background(launch: (accepted: (id: string) => void) => Promise<unknown>) {
    return new Promise<ShiftView>((resolve, reject) => {
      let id: string | undefined;
      void launch((accepted) => {
        id = accepted;
        active.add(id);
        resolve(view(shiftState(root, id)));
      }).then(() => {
        if (!id) reject(new Error('shift_already_ended'));
      }, reject).finally(() => { if (id) active.delete(id); });
    });
  }
  function stream(request: Request, path: string, context: { shiftId?: string; job?: Job }) {
    const raw = request.headers.get('last-event-id') ?? new URL(request.url).searchParams.get('after');
    const cursor = raw == null || raw === '' || raw === '0' ? 0 : numberId(raw, 'invalid_event_cursor');
    if (streams >= 16) throw new Error('too_many_event_streams');
    streams++;
    try { return eventStream(path, cursor, request.signal, (value) => eventView(value, context), () => { streams--; }, options.pollMs); }
    catch (error) { streams--; throw error; }
  }

  api.get('/api/repositories', async (c) => c.json((await queue.status()).repositories));
  // Operator-approved policy aliases and their readiness. Read-only: no route accepts a policy path.
  api.get('/api/policies', async (c) => c.json(policyReadiness(root, policies(), (await queue.status()).repositories)));
  api.get('/api/onboarding', (c) => c.json(onboarding
    ? { enabled: true, managedDirectory: onboarding.managed, githubCredentials: onboarding.credentials, defaults: ONBOARDING_DEFAULTS, limits: ONBOARDING_LIMITS }
    : { enabled: false }));
  api.post('/api/onboarding/inspect', async (c) => {
    if (!onboarding) throw new Error('onboarding_disabled');
    const body = await parseBody(c.req.raw);
    if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'repository')) throw new Error('invalid_repository_input');
    return c.json(await onboarding.inspect(body.repository));
  });
  api.post('/api/onboarding/approve', async (c) => {
    if (!onboarding) throw new Error('onboarding_disabled');
    return c.json(await onboarding.approve(await parseBody(c.req.raw)), 201);
  });
  api.post('/api/repositories', async (c) => {
    const body = await parseBody(c.req.raw);
    if (Object.keys(body).length !== 2 || typeof body.repository !== 'string' || typeof body.policyId !== 'string' || !policyIdPattern.test(body.policyId)) {
      throw new Error('invalid_registration');
    }
    const { repository, policyId } = body as unknown as RegisterRepository;
    const name = repositoryName(repository);
    const policy = policies().get(policyId);
    if (!policy) throw new Error('policy_not_found');
    if ((await queue.status()).repositories.some((item) => item.name === name)) throw new Error('repository_already_registered');
    return c.json(await queue.register(name, policy), 201);
  });
  api.get('/api/repositories/:id', async (c) => c.json((await repo(c.req.param('id'))).repository));
  api.get('/api/repositories/:id/prs', async (c) => c.json((await repo(c.req.param('id'))).jobs.filter((item) => item.current)));
  // Read-only GitHub reconciliation of one enabled repository's open PRs. It runs no job and makes no model call.
  // It takes the queue worker lock, so it returns 409 queue_busy while a shift is executing a job.
  api.post('/api/repositories/:id/discover', async (c) => {
    const { repository } = await repo(c.req.param('id'));
    if (!queue.discover) throw new Error('not_found');
    if (!repository.enabled) throw new Error('repository_paused');
    const [result] = await queue.discover(repository.name);
    if (!result) throw new Error('repository_paused');
    if (result.error) throw new Error(/^github_(?:http_\d{3}|repository_identity_mismatch)$/.test(result.error) || result.error === 'queue_busy' ? result.error : 'discovery_failed');
    const jobs = (await queue.status()).jobs.filter((item) => item.repositoryId === repository.id && item.current);
    return c.json({ repository: repository.name, open: result.open ?? 0, jobs });
  });
  for (const action of ['enable', 'pause'] as const) {
    api.post(`/api/repositories/:id/${action}`, async (c) => {
      const { repository } = await repo(c.req.param('id'));
      return c.json(await queue.setEnabled(repository.name, action === 'enable'));
    });
  }

  api.get('/api/jobs', async (c) => {
    const { repository, status } = c.req.query();
    const name = repository === undefined ? undefined : repositoryName(repository);
    if (status !== undefined && !jobStatuses.some((value) => value === status)) throw new Error('invalid_job_status');
    return c.json((await queue.status()).jobs.filter((item) => (!name || item.repository === name) && (!status || item.status === status)));
  });
  api.get('/api/jobs/:id', async (c) => c.json(jobDetail(root, await job(c.req.param('id')))));
  api.get('/api/jobs/:id/publication', async (c) => {
    if (!publication) throw new Error('publication_disabled');
    return c.json(await publication.view(numberId(c.req.param('id'), 'invalid_job_id')));
  });
  for (const action of ['publish', 'merge'] as const) {
    api.post(`/api/jobs/:id/publication/${action}`, async (c) => {
      if (!publication) throw new Error('publication_disabled');
      // The browser proxy never forwards this header. Even same-origin browser calls may not authorize a GitHub write.
      if (c.req.header('origin') !== undefined || c.req.header('sec-fetch-site') !== undefined ||
          !publication.authorize(c.req.header('x-tywin-approval'))) throw new Error('approval_required');
      const approval = parsePublicationApproval(action, await parseBody(c.req.raw));
      const operation = await publication.execute(numberId(c.req.param('id'), 'invalid_job_id'), approval);
      return operation.problem ? c.json({ ...operation.problem, operation }, approvalResponses[operation.problem.error]) : c.json(operation, 201);
    });
  }
  api.get('/api/jobs/:id/checkpoints', async (c) => c.json(checkpoints(root, await job(c.req.param('id')))));
  api.get('/api/jobs/:id/diff', async (c) => {
    const patch = verifiedDiff(root, await job(c.req.param('id')));
    if (patch === null) throw new Error('artifact_not_found');
    c.header('Content-Disposition', 'attachment; filename="repair.diff"');
    return c.text(patch);
  });
  api.get('/api/jobs/:id/recovery', async (c) => {
    const row = await job(c.req.param('id'));
    const directory = runDirectory(root, row);
    return c.json(directory ? recoveryHistory(join(directory, 'events.jsonl'), { job: row }) : []);
  });
  api.get('/api/jobs/:id/events', async (c) => {
    const row = await job(c.req.param('id'));
    const directory = runDirectory(root, row);
    if (!directory) throw new Error('artifact_not_found');
    return stream(c.req.raw, join(directory, 'events.jsonl'), { job: row });
  });

  api.get('/api/notifications', (c) => c.json(notifications));
  api.get('/api/shifts', (c) => c.json(shiftHistory(root).map(view)));
  api.post('/api/shifts', async (c) => {
    const config = shiftConfig(await parseBody(c.req.raw));
    return c.json(await background((accepted) => shift.start(config, accepted)), 202);
  });
  api.get('/api/shifts/:id', (c) => c.json(view(shiftState(root, c.req.param('id')))));
  api.post('/api/shifts/:id/stop', (c) => {
    const state = shiftState(root, c.req.param('id'));
    if (state.endedAt !== undefined) throw new Error('shift_already_ended');
    shift.stop(state.id);
    return c.json(view(state), 202);
  });
  api.post('/api/shifts/:id/resume', async (c) => {
    const state = shiftState(root, c.req.param('id'));
    if (state.endedAt !== undefined) throw new Error('shift_already_ended');
    return c.json(await background((accepted) => shift.resume(state.id, accepted)), 202);
  });
  api.get('/api/shifts/:id/recovery', (c) => {
    const state = shiftState(root, c.req.param('id'));
    return c.json(recoveryHistory(join(shiftDirectory(root, state.id), 'events.jsonl'), { shiftId: state.id }));
  });
  api.get('/api/shifts/:id/events', (c) => {
    const state = shiftState(root, c.req.param('id'));
    return stream(c.req.raw, join(shiftDirectory(root, state.id), 'events.jsonl'), { shiftId: state.id });
  });
  api.get('/api/shifts/:id/notifications', (c) => {
    const { id } = shiftState(root, c.req.param('id'));
    return c.json(notificationView(id, jsonArtifact<ShiftNotifications>(join(shiftDirectory(root, id), NOTIFICATIONS_FILE))));
  });
  api.get('/api/shifts/:id/brief', (c) => {
    const { id } = shiftState(root, c.req.param('id'));
    const { repository, format = 'json', download } = c.req.query();
    if (!['json', 'md'].includes(format)) throw new Error('invalid_brief_format');
    const directory = shiftDirectory(root, id);
    const saved = jsonArtifact<MorningBrief>(join(directory, 'brief.json'));
    if (!saved || saved.shiftId !== id) throw new Error('artifact_not_found');
    let brief = saved;
    if (repository !== undefined) {
      const name = repositoryName(repository);
      const repositories = saved.repositories.filter((item) => item.repository === name);
      if (!repositories.length) throw new Error('repository_not_found');
      brief = { ...saved, repositories, unresolved: saved.unresolved.filter(({ job }) => job.repository === name),
        recovery: saved.recovery.filter((event) => event.repository === name || event.repository === null) };
    }
    if (download === '1' || format === 'md') c.header('Content-Disposition', `attachment; filename="${id}.${format}"`);
    if (format === 'json') return c.json(brief);
    const markdown = repository === undefined ? artifact(join(directory, 'brief.md')) ?? renderBrief(brief) : renderBrief(brief);
    return c.text(markdown, 200, { 'Content-Type': 'text/markdown; charset=utf-8' });
  });
  /** Report status. `stale` means the brief changed after the PDFs were rendered (for example after a resume). */
  const reportView = (id: string, ended: boolean): ReportView => {
    const directory = shiftDirectory(root, id);
    const status = readReportStatus(directory);
    const brief = binaryArtifact(join(directory, 'brief.json'));
    const current = brief ? createHash('sha256').update(brief).digest('hex') : null;
    const files = Object.fromEntries((Object.keys(REPORT_FILES) as (keyof typeof REPORT_FILES)[])
      .flatMap((kind) => status?.files[kind] ? [[kind, { bytes: status.files[kind].bytes, pages: status.files[kind].pages }]] : [])) as ReportView['files'];
    return {
      shiftId: id, ended, briefAvailable: current !== null,
      state: !status ? 'missing' : status.state === 'failed' ? 'failed' : status.briefSha256 !== current ? 'stale' : 'ready',
      generatedAt: status?.generatedAt ?? null, error: status?.error ?? null, files,
      generating: generating.has(id),
    };
  };
  const generating = new Set<string>();
  api.get('/api/shifts/:id/reports', (c) => {
    const state = shiftState(root, c.req.param('id'));
    return c.json(reportView(state.id, state.endedAt !== undefined));
  });
  /** Regenerates both PDFs from persisted evidence. Never re-sends notifications and never edits the brief. */
  api.post('/api/shifts/:id/reports', async (c) => {
    const state = shiftState(root, c.req.param('id'));
    if (state.endedAt === undefined) throw new Error('shift_not_ended');
    if (!binaryArtifact(join(shiftDirectory(root, state.id), 'brief.json'))) throw new Error('artifact_not_found');
    generating.add(state.id);
    try { await (options.reports ?? writeReports)(root, state.id); } finally { generating.delete(state.id); }
    return c.json(reportView(state.id, true));
  });
  api.get('/api/shifts/:id/reports/:kind', (c) => {
    const { id } = shiftState(root, c.req.param('id'));
    const kind = reportKind(c.req.param('kind'));
    const status = readReportStatus(shiftDirectory(root, id));
    const bytes = status?.files[kind] ? binaryArtifact(join(shiftDirectory(root, id), REPORT_FILES[kind])) : null;
    if (!bytes) throw new Error('report_not_generated');
    const name = `tywin-${kind === 'executive' ? 'morning-brief' : 'engineering-report'}-${id.slice(6, 14)}.pdf`;
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${c.req.query('inline') === '1' ? 'inline' : 'attachment'}; filename="${name}"`,
    });
  });
  return api;
}
