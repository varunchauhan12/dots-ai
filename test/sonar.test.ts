import { expect, test, vi } from 'vitest';
import { sonarClient } from '../src/sonar.ts';
import { sonarProject } from '../src/sonar-contract.ts';

const project = { projectKey: 'fixture_app', branch: 'demo/one' };
const revision = 'a'.repeat(40);
const stale = 'b'.repeat(40);
const analysis = (revision?: string, key = 'analysis-1') => Response.json({ analyses: [{ key, revision }] });
const gate = () => Response.json({ projectStatus: { status: 'ERROR' } });
const issues = () => Response.json({ issues: [{ component: 'fixture_app:src/value.ts', rule: 'typescript:S123', line: 2, message: 'Fix fixture-token.' }] });

function client(...responses: (() => Response)[]) {
  const fetcher = vi.fn<typeof fetch>(async () => responses.shift()!());
  return { fetcher, read: sonarClient({ request: fetcher, token: 'fixture-token', retryMs: 0 }) };
}

test('uses branch history, pins the gate to its analysis and sanitizes matching findings', async () => {
  const { fetcher, read } = client(() => analysis(revision), gate, issues, () => analysis(revision));
  const evidence = await read(project, revision);
  expect(evidence).toMatchObject({ status: 'current', analyzedRevision: revision, gate: 'ERROR', findingsStatus: 'available',
    findings: [{ path: 'src/value.ts', line: 2, message: 'Fix [redacted].' }] });
  expect(JSON.stringify(evidence)).not.toContain('fixture-token');
  const urls = fetcher.mock.calls.map(([input, init]) => {
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-token');
    const url = new URL(String(input));
    expect(url.origin).toBe('https://sonarcloud.io');
    return url;
  });
  expect(urls[0].searchParams.get('branch')).toBe(project.branch);
  expect(urls[1].searchParams.get('analysisId')).toBe('analysis-1');
  expect(urls[2].searchParams.get('resolved')).toBe('false');
});

test.each([[stale, 'stale'], [undefined, 'unknown']])('does not retrieve findings for unproven revision %s', async (analyzed, status) => {
  const { read, fetcher } = client(() => analysis(analyzed), gate);
  expect(await read(project, revision)).toMatchObject({ status, findingsStatus: 'not_applicable', findings: [], gate: 'ERROR' });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('withholds findings if analysis changes during the lookup', async () => {
  const { read } = client(() => analysis(revision), gate, issues, () => analysis(stale, 'analysis-2'));
  expect(await read(project, revision)).toMatchObject({ status: 'current', findings: [], findingsStatus: 'unavailable' });
});

test('does not send a credential for a public project and does not turn an unavailable gate into a pass', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(analysis(revision))
    .mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValueOnce(issues()).mockResolvedValueOnce(analysis(revision));
  const read = sonarClient({ request: fetcher });
  expect(await read(project, revision)).toMatchObject({ status: 'current', gate: null, findingsStatus: 'available' });
  for (const [, options] of fetcher.mock.calls) expect(new Headers(options?.headers).has('Authorization')).toBe(false);
});

test('bounds transient retries, does not retry forbidden access, and treats empty history as unavailable', async () => {
  const failure = client(() => { throw new Error('private transport detail'); }, () => new Response(null, { status: 503 }));
  expect(await failure.read(project, revision)).toMatchObject({ status: 'unavailable', gate: null });
  expect(failure.fetcher).toHaveBeenCalledTimes(2);
  const forbidden = client(() => new Response(null, { status: 403 }));
  expect((await forbidden.read(project, revision)).status).toBe('unavailable');
  expect(forbidden.fetcher).toHaveBeenCalledTimes(1);
  expect((await client(() => Response.json({ analyses: [] })).read(project, revision)).status).toBe('unavailable');
  expect(() => sonarProject({ ...project, token: 'secret' })).toThrow('invalid_sonar_project');
});
