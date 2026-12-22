import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { approveCommit } from '../src/approve-commit.ts';
import type { PublishHandoff } from '../src/publication-contract.ts';
import { parsePublicationConfig } from '../src/publication-config.ts';
import { publicationGitHub } from '../src/publication-github.ts';

const patch = 'diff --git a/src/example.ts b/src/example.ts\n';
const identity = { repository: 'example/repo', repositoryId: 42, runId: 'run-11111111-1111-1111-1111-111111111111' };
const revision = { baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), baseRef: 'main', headRef: 'topic/fix' };
const approval = { action: 'publish' as const, patchSha256: createHash('sha256').update(patch).digest('hex'), ...revision };
const input: PublishHandoff = { version: 1, jobId: 7, prNumber: 20, ...identity, approval };
const settings = { port: 4317, bearer: 'fixture-api-bearer', secret: Buffer.alloc(32, 1).toString('hex') };
const commitSha = 'c'.repeat(40);

function fixture() {
  const request = vi.fn<typeof fetch>();
  request.mockResolvedValueOnce(Response.json({ job: { id: 7, number: 20, ...identity, ...revision, current: true, status: 'repaired' } }));
  const view = () => Response.json({ jobId: 7, publication: null, publish: { eligible: true, approval } });
  const terminal = { confirm: vi.fn(async () => 'COMMIT example/repo#20'), print: vi.fn() };
  return { request, view, terminal };
}

test('sends one credentialed loopback POST only after exact interactive authorization', async () => {
  const { request, view, terminal } = fixture();
  request.mockResolvedValueOnce(view()).mockResolvedValueOnce(new Response(patch))
    .mockResolvedValueOnce(Response.json({ state: 'succeeded', action: 'publish', commitSha }, { status: 201 }));
  await expect(approveCommit(input, settings, terminal, request)).resolves.toBe(true);
  expect(terminal.confirm).toHaveBeenCalledOnce();
  expect(terminal.print).toHaveBeenLastCalledWith(expect.stringContaining(`https://github.com/example/repo/commit/${commitSha}`));
  expect(request).toHaveBeenCalledTimes(4);
  for (const [, options] of request.mock.calls.slice(0, 3)) expect(options?.headers).toEqual({ Authorization: `Bearer ${settings.bearer}` });
  expect(request).toHaveBeenLastCalledWith('http://127.0.0.1:4317/api/jobs/7/publication/publish', expect.objectContaining({
    method: 'POST', redirect: 'error',
    headers: expect.objectContaining({ 'X-Tywin-Approval': settings.secret }),
  }));
  expect(JSON.parse(String(request.mock.calls[3]?.[1]?.body))).toEqual(approval);
});

test('cancellation never submits the approval', async () => {
  const { request, view, terminal } = fixture();
  request.mockResolvedValueOnce(view()).mockResolvedValueOnce(new Response(patch));
  terminal.confirm.mockResolvedValueOnce('');
  await expect(approveCommit(input, settings, terminal, request)).resolves.toBe(false);
  expect(request).toHaveBeenCalledTimes(3);
  expect(terminal.print).toHaveBeenLastCalledWith('Cancelled. No write was sent.');
});

test.each(['changed binding', 'changed patch', 'unauthorized', 'duplicate'])('blocks %s without asking for confirmation', async (kind) => {
  const { request, view, terminal } = fixture();
  if (kind === 'changed patch') request.mockResolvedValueOnce(view()).mockResolvedValueOnce(new Response('other patch'));
  else if (kind === 'changed binding') request.mockResolvedValueOnce(Response.json({ jobId: 7, publish: { eligible: true,
    approval: { ...approval, baseSha: 'd'.repeat(40) } } }));
  else if (kind === 'unauthorized') request.mockResolvedValueOnce(Response.json({ error: 'unauthorized' }, { status: 401 }));
  else request.mockResolvedValueOnce(Response.json({ jobId: 7, publication: { state: 'submitted' } }));
  await expect(approveCommit(input, settings, terminal, request)).rejects.toThrow('No write was sent');
  expect(terminal.confirm).not.toHaveBeenCalled();
  expect(request.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
});

test.each(['revision_stale', 'approval_required', 'already_attempted', 'github_write_uncertain', 'network'])('never retries %s after submission', async (error) => {
  const { request, view, terminal } = fixture();
  request.mockResolvedValueOnce(view()).mockResolvedValueOnce(new Response(patch));
  if (error === 'network') request.mockRejectedValueOnce(new Error('connection lost'));
  else request.mockResolvedValueOnce(Response.json({ error, ...(error === 'github_write_uncertain' ? { operation: { state: 'uncertain' } } : {}) }, { status: 409 }));
  await expect(approveCommit(input, settings, terminal, request)).rejects.toThrow(
    error === 'network' || error === 'github_write_uncertain' ? 'Do not resubmit' : error);
  expect(request.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

test('rejects malformed handoffs and endpoint settings before any API request', async () => {
  const { request, terminal } = fixture();
  for (const value of [null, { ...input, version: 2 }, { ...input, runId: 'unknown' }, { ...input, repositoryId: 0 }, { ...input, approval: null }]) {
    await expect(approveCommit(value, settings, terminal, request)).rejects.toThrow('Invalid approval file');
  }
  for (const change of [{ port: 65_536 }, { port: 0 }, { bearer: '' }, { secret: 'invalid' }]) {
    await expect(approveCommit(input, { ...settings, ...change }, terminal, request)).rejects.toThrow('Missing or invalid local API credentials or port');
  }
  expect(request).not.toHaveBeenCalled();
  expect(terminal.confirm).not.toHaveBeenCalled();
});

test('refuses an approval copied from a different persisted run', async () => {
  const { request, terminal } = fixture();
  await expect(approveCommit({ ...input, runId: 'run-22222222-2222-4222-8222-222222222222' }, settings, terminal, request))
    .rejects.toThrow('job or revision no longer matches');
  expect(request).toHaveBeenCalledTimes(1);
  expect(terminal.confirm).not.toHaveBeenCalled();
});

test('reports a GitHub rejection without emitting a commit link or repeating the write', async () => {
  const { request, terminal, view } = fixture();
  request.mockResolvedValueOnce(view()).mockResolvedValueOnce(new Response(patch)).mockResolvedValueOnce(Response.json({
    error: 'github_write_rejected', operation: { state: 'rejected' },
  }, { status: 502 }));
  await expect(approveCommit(input, settings, terminal, request)).rejects.toThrow('GitHub rejected publication');
  expect(request.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
  expect(terminal.print).not.toHaveBeenCalledWith(expect.stringContaining('https://github.com'));
});

test('publish-only configuration needs no merge credential and cannot invoke the existing merge transport', async () => {
  const config = parsePublicationConfig({ operatorSecret: settings.secret, credentials: { read: 'read'.repeat(8), publish: 'publish'.repeat(8) },
    repositories: [{ name: identity.repository, repositoryId: identity.repositoryId, baseRef: 'main', headPrefix: 'topic/' }] }, []);
  expect(config.policies.get(identity.repository)?.mergeMethod).toBeUndefined();
  const transport = vi.fn<typeof fetch>();
  const github = publicationGitHub(config.credentials, transport);
  await expect(github.merge({ repository: identity.repository, repositoryId: identity.repositoryId, number: 20 }, revision, 'squash'))
    .rejects.toThrow('merge_disabled');
  expect(transport).not.toHaveBeenCalled();
});
