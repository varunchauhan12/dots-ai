import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/api/client.ts';
import { shiftId } from './fixture.ts';
import { startBackend } from './fixture-server.ts';
import { close, startProxy } from './helpers.ts';

let backend: Awaited<ReturnType<typeof startBackend>>;
let proxy: Awaited<ReturnType<typeof startProxy>>;
const realFetch = globalThis.fetch;

/** Behaves like the browser: relative URLs on the console origin, with an Origin header. */
function browserFetch(origin: string): typeof fetch {
  return ((input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Origin', origin);
    return realFetch(`${origin}${input}`, { ...init, headers });
  }) as typeof fetch;
}

beforeAll(async () => {
  backend = await startBackend();
  proxy = await startProxy(backend.url);
  vi.stubGlobal('fetch', browserFetch(proxy.origin));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (proxy) await close(proxy.server);
  if (backend) await backend.stop();
});

describe('console client → proxy → real Tywin API', () => {
  it('reads repositories, jobs and job evidence', async () => {
    expect((await api.repositories()).map((repo) => repo.name)).toEqual(['acme/stockroom']);
    expect((await api.jobs({ repository: 'acme/stockroom', status: 'repaired' })).map((job) => job.id)).toEqual([1]);
    const detail = await api.job(1);
    expect(detail.diffAvailable).toBe(true);
    expect(detail.baseline[0]).toMatchObject({ failed: 14, total: 133 });
    expect(detail.validation[0]).toMatchObject({ failed: 0, status: 'passed' });
    expect(detail.findings.map((finding) => finding.role)).toEqual(['investigator']);
    expect(detail.report).not.toHaveProperty('repository');
    expect(await api.jobDiff(1)).toContain("router.get('/products')");
  });

  it('serves checkpoints without internal state, and recorded recovery', async () => {
    const checkpoints = await api.jobCheckpoints(1);
    expect(checkpoints.map((view) => view.workflowRunId)).toEqual(['workflow_run_a', 'workflow_run_b']);
    expect(JSON.stringify(checkpoints)).not.toContain('internal-state');
    expect((await api.jobRecovery(1)).map((event) => event.kind)).toEqual(['run.resuming']);
    expect((await api.shiftRecovery(shiftId)).map((event) => event.kind)).toEqual(['job.interrupted', 'job.recovered']);
  });

  it('reports an unfinished shift as not observed, then inspects, stops and resumes it', async () => {
    const [view] = await api.shifts();
    expect(view).toMatchObject({ process: 'not_observed_here', stopRequested: false });
    expect(view!.persisted.endedAt).toBeUndefined();
    expect((await api.stopShift(shiftId)).stopRequested).toBe(true);
    expect((await api.resumeShift(shiftId)).process).toBe('running_here');
    expect(backend.calls).toEqual([`stop:${shiftId}`, `resume:${shiftId}`]);
  });

  it('filters the morning brief by repository on the server', async () => {
    expect((await api.brief(shiftId)).repositories.map((group) => group.repository)).toEqual(['acme/stockroom']);
    expect((await api.brief(shiftId, 'acme/stockroom')).repositories[0]!.processed[0]!.diff).toContain('repair.diff');
    await expect(api.brief(shiftId, 'acme/other')).rejects.toMatchObject({ status: 404, code: 'repository_not_found' });
  });

  it('validates exact revision authorization in the real shift config parser', async () => {
    const config = { repositories: ['acme/stockroom'], durationSeconds: 60, discoverySeconds: 30, jobTimeoutSeconds: 30, maxJobs: 1, maxRetries: 0, maxModelRequests: 0 };
    const entry = { repository: 'acme/stockroom', number: 12, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
    await expect(api.startShift({ ...config, authorizedPullRequests: [entry] })).rejects.toMatchObject({ status: 409, code: 'shift_scheduler_busy' });
    expect(JSON.parse(backend.calls.at(-1)!.slice('start:'.length))).toEqual({ ...config, authorizedPullRequests: [entry] });
    await expect(api.startShift({ ...config, authorizedPullRequests: [{ ...entry, headSha: 'b'.repeat(39) }] }))
      .rejects.toMatchObject({ status: 400, code: 'invalid_shift_authorized_pull_requests' });
    await expect(api.startShift({ ...config, authorizedPullRequests: [{ ...entry, repository: 'acme/other' }] }))
      .rejects.toMatchObject({ status: 400, code: 'invalid_shift_authorized_pull_requests' });
    await expect(api.startShift({ ...config, authorizedPullRequests: [entry, entry] }))
      .rejects.toMatchObject({ status: 400, code: 'invalid_shift_authorized_pull_requests' });
  });

  it('serves brief timing that matches the persisted shift state', async () => {
    const brief = await api.brief(shiftId);
    const [view] = await api.shifts();
    expect(brief.timing).toEqual({ executionMs: view!.persisted.executionMs, idleMs: view!.persisted.idleMs, downtimeMs: view!.persisted.downtimeMs });
    expect(brief.modelRequests).toMatchObject({ observed: view!.persisted.observedRequests, budgetCharged: view!.persisted.reservedRequests });
  });

  it('reports that this API has no publication routes yet', async () => {
    const { publicationView } = await import('../../src/api/publication.ts');
    await expect(publicationView(1)).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });

  it('maps API validation errors for registration', async () => {
    await expect(api.registerRepository('acme/stock', 'missing')).rejects.toMatchObject({ code: 'policy_not_found' });
    await expect(api.registerRepository('acme/stock', '../escape')).rejects.toMatchObject({ code: 'invalid_registration' });
  });
});
