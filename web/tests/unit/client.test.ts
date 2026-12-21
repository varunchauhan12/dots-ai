import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, briefPath, jobsQuery, onRequestOutcome } from '../../src/api/client.ts';

afterEach(() => vi.unstubAllGlobals());

describe('API client', () => {
  it('calls same-origin /api paths with the console header and never an Authorization header', async () => {
    const fetch = vi.fn(async () => Response.json([]));
    vi.stubGlobal('fetch', fetch);
    await api.stopShift('shift-1');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(url).toBe('/api/shifts/shift-1/stop');
    expect(init.method).toBe('POST');
    expect(headers.get('X-Tywin-Console')).toBe('1');
    expect(headers.has('Authorization')).toBe(false);
    expect(init.body).toBeUndefined();
  });

  it('sends JSON bodies for registration and shift start', async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    await api.registerRepository('acme/stock', 'stock');
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({ repository: 'acme/stock', policyId: 'stock' });
  });

  it.each([
    [401, 'unauthorized', 'unauthorized'],
    [502, 'backend_unreachable', 'backend_offline'],
    [502, 'github_http_404', 'upstream'],
    [409, 'shift_scheduler_busy', 'conflict'],
    [422, 'policy_not_found', 'invalid'],
    [404, 'artifact_not_found', 'not_found'],
  ])('classifies %i %s as %s', async (status, code, kind) => {
    vi.stubGlobal('fetch', async () => Response.json({ error: code }, { status }));
    const error = await api.repositories().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code, kind });
  });

  it('reports a network failure as the console server being offline', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    const outcomes: unknown[] = [];
    const stop = onRequestOutcome((outcome) => outcomes.push(outcome));
    await expect(api.shifts()).rejects.toMatchObject({ kind: 'proxy_offline' });
    stop();
    expect(outcomes).toHaveLength(1);
  });

  it('builds filter and brief URLs', () => {
    expect(jobsQuery({ repository: 'acme/stock', status: 'repaired' })).toBe('?repository=acme%2Fstock&status=repaired');
    expect(jobsQuery()).toBe('');
    expect(briefPath('shift-1', { repository: 'acme/stock', format: 'md' })).toBe('/api/shifts/shift-1/brief?repository=acme%2Fstock&format=md');
    expect(briefPath('shift-1', { download: true })).toBe('/api/shifts/shift-1/brief?download=1');
  });
});
