import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { createApi } from '../src/api.ts';
import { gitDiff } from '../src/external-git.ts';
import { createPublication } from '../src/publication.ts';
import type { PublicationPolicy } from '../src/publication.ts';
import type { LivePull, PublicationGitHub } from '../src/publication-github.ts';
import type { MergeApproval, PublicationCheck, PublicationView, PublishApproval } from '../src/publication-contract.ts';
import type { Job, Repository } from '../src/queue-contract.ts';
import { atomicJson } from '../src/recovery.ts';

const bearer = 'api-test-token-at-least-thirty-two-characters';
const secret = '1'.repeat(64);
const baseSha = 'b'.repeat(40), publishedSha = 'c'.repeat(40), mergedSha = 'd'.repeat(40);
const required = [{ kind: 'ci', name: 'quality', appId: 1 }, { kind: 'sonar', name: 'SonarCloud Code Analysis', appId: 2 }] as const;
const roots: string[] = [];
const services: ReturnType<typeof createPublication>[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(directory: string, ...args: string[]) {
  const proc = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: directory, encoding: 'utf8' });
  expect(proc.status, proc.stderr).toBe(0);
  return proc.stdout.trim();
}

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-pub-test-'));
  roots.push(root);
  const checkout = join(root, 'checkout');
  const before = 'export const width = 2;\n', after = 'export const width = 3;\n';
  const file = 'src/value.ts';
  for (const name of ['checkout', 'before', 'after']) {
    mkdirSync(join(root, name, 'src'), { recursive: true });
    writeFileSync(join(root, name, file), name === 'after' ? after : before, { mode: 0o644 });
  }
  git(checkout, 'init', '-b', 'fixture');
  git(checkout, 'remote', 'add', 'origin', 'https://github.com/fixture/stock.git');
  git(checkout, 'add', file);
  git(checkout, 'commit', '-m', 'Fixture');
  const headSha = git(checkout, 'rev-parse', 'HEAD');
  const repository: Repository = { id: 5, name: 'fixture/stock', enabled: true,
    policy: { repository: checkout, editable: ['src/'], tests: ['test'], install: false, loopback: false } };
  const runId = 'run-11111111-1111-4111-8111-111111111111';
  const dir = join(root, '.tywin', runId);
  mkdirSync(dir, { recursive: true });
  const job: Job = { id: 1, number: 42, repositoryId: 5, headRepositoryId: 5, repository: repository.name,
    title: 'Fixture', status: 'repaired', current: true, runId, outcome: 'repair_validated', baseSha, headSha, updatedAt: new Date().toISOString() };
  const identity = { jobId: job.id, githubRepository: repository.name, repositoryId: 5, prNumber: 42, baseSha, headSha };
  const patch = gitDiff(root, [file]);
  const terminal = { status: 'succeeded', outcome: 'repair_validated' };
  const beforeTest = { script: 'test', status: 'failed', total: 1, failed: 1, inventory: 'inventory', exitCode: 1 };
  const afterTest = { ...beforeTest, status: 'passed', failed: 0, exitCode: 0 };
  atomicJson(join(dir, 'run.json'), { version: 2, runId, originalWorkflowRunId: 'wf-1' });
  atomicJson(join(dir, 'report.json'), { ...terminal, runId, originalWorkflowRunId: 'wf-1', repository: checkout,
    job: identity, commit: headSha, diff: 'repair.diff', baseline: [beforeTest], validation: [afterTest] });
  atomicJson(join(dir, 'external.json'), { ...repository.policy, revision: headSha, commit: headSha, workflowVersion: 2, job: identity });
  atomicJson(join(dir, 'checkpoint.json'), { ...identity, runId, workflowRunId: 'wf-1', terminal, checkpoint: { phase: 'finished', state: { nodes: {
    repair: { content: { edits: [{ path: file, before, after }] } }, enforce: { content: { patch } },
    review: { content: { verdict: 'approve' } }, validate: { content: { outcome: 'repair_validated' } },
  } } } });
  writeFileSync(join(dir, 'repair.diff'), patch);
  const live: LivePull = { baseSha, headSha, baseRef: 'main', headRef: 'topic/fix', open: true, draft: false };
  const github = {
    pull: vi.fn<PublicationGitHub['pull']>(async () => ({ ...live })),
    publish: vi.fn<PublicationGitHub['publish']>(async () => { live.headSha = publishedSha; return publishedSha; }),
    merge: vi.fn<PublicationGitHub['merge']>(async () => { live.open = false; return mergedSha; }),
    checks: vi.fn<PublicationGitHub['checks']>(async (_target, _revision, checks) => checks.map((check) => ({ ...check, status: 'passed' }))),
    mergeable: vi.fn<PublicationGitHub['mergeable']>(async () => true),
  };
  const policies = new Map<string, PublicationPolicy>([[repository.name,
    { repositoryId: 5, baseRef: 'main', headPrefix: 'topic/', checks: [...required], mergeMethod: 'squash' }]]);
  const snapshot = () => ({ jobs: [job], repositories: [repository] });
  const create = () => {
    const result = createPublication(root, snapshot, secret, policies, github);
    services.push(result);
    return result;
  };
  const service = create();
  const api = createApi({ root, token: bearer, policies: new Map(), publication: service,
    queue: { status: vi.fn(), register: vi.fn(), setEnabled: vi.fn() }, shift: { start: vi.fn(), resume: vi.fn(), stop: vi.fn() } });
  const url = '/api/jobs/1/publication';
  const status = async () => {
    const response = await api.request(url, { headers: { Authorization: `Bearer ${bearer}` } });
    expect(response.status).toBe(200);
    return response.json() as Promise<PublicationView>;
  };
  const submit = (action: string, value: unknown, headers: Record<string, string> = {}) => api.request(`${url}/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', 'X-Tywin-Approval': secret, ...headers },
    body: JSON.stringify(value),
  });
  return { root, dir, api, job, live, github, repository, status, submit, service, create, checkout };
}

async function approval<T extends PublishApproval | MergeApproval>(view: { eligible: true; approval: T } | { eligible: false }): Promise<T> {
  expect(view.eligible).toBe(true);
  if (!view.eligible) throw new Error('expected_eligibility');
  return view.approval;
}

test('requires direct operator credentials and an explicit action-specific approval', async () => {
  const { github, status, submit } = fixture();
  const publish = await approval((await status()).publish);
  const expectFailure = async (response: Response, status: number, error: string) => {
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error });
  };
  await expectFailure(await submit('publish', publish, { Authorization: 'Bearer wrong' }), 401, 'unauthorized');
  await expectFailure(await submit('publish', publish, { 'X-Tywin-Approval': '' }), 403, 'approval_required');
  await expectFailure(await submit('publish', publish, { 'Sec-Fetch-Site': 'same-origin' }), 403, 'approval_required');
  await expectFailure(await submit('publish', { ...publish, action: undefined }), 400, 'invalid_approval');
  await expectFailure(await submit('merge', publish), 400, 'invalid_approval');
  expect(github.publish).not.toHaveBeenCalled();
  expect(github.merge).not.toHaveBeenCalled();
});

test('binds both revisions and the patch, rejects unauthorized forks, and checks again before publishing', async () => {
  const { dir, github, job, live, status, submit } = fixture();
  const approved = await approval((await status()).publish);
  const wrongDigest = await submit('publish', { ...approved, patchSha256: 'f'.repeat(64) });
  expect(await wrongDigest.json()).toMatchObject({ error: 'approval_mismatch' });
  for (const revision of [{ baseSha: 'e'.repeat(40) }, { headSha: 'e'.repeat(40) }, { open: false }]) {
    Object.assign(live, revision);
    const response = await submit('publish', approved);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'revision_stale' });
    Object.assign(live, { ...approved, open: true });
  }
  job.headRepositoryId = 99;
  expect((await status()).publish).toMatchObject({ eligible: false, error: 'repository_not_authorized' });
  job.headRepositoryId = job.repositoryId;
  github.pull.mockResolvedValueOnce({ ...live }).mockResolvedValueOnce({ ...live, headSha: 'f'.repeat(40) });
  expect(await (await submit('publish', approved)).json()).toMatchObject({ error: 'revision_stale' });
  writeFileSync(join(dir, 'repair.diff'), 'diff --git a/package.json b/package.json\n');
  expect(await (await submit('publish', approved)).json()).toMatchObject({ error: 'repair_artifact_invalid' });
  expect(github.publish).not.toHaveBeenCalled();
});

test('fails closed on unverified jobs, a narrowed edit policy, and paused repositories', async () => {
  const { github, job, repository, status } = fixture();
  job.status = 'failed';
  expect((await status()).publish).toMatchObject({ error: 'repair_not_verified' });
  job.status = 'repaired';
  repository.policy.editable = ['lib/'];
  expect((await status()).publish).toMatchObject({ error: 'repair_artifact_invalid' });
  repository.enabled = false;
  expect((await status()).publish).toMatchObject({ error: 'repository_not_authorized' });
  expect(github.publish).not.toHaveBeenCalled();
});

test('publishes one isolated commit, never merges implicitly, and durably deduplicates both approvals', async () => {
  const { root, checkout, create, github, job, status, submit } = fixture();
  const publish = await approval((await status()).publish);
  const results = await Promise.all([submit('publish', publish), submit('publish', publish)]);
  expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(github.publish).toHaveBeenCalledExactlyOnceWith(job, publish, [
    { path: 'src/value.ts', contents: Buffer.from('export const width = 3;\n').toString('base64') },
  ], expect.any(String));
  expect(git(checkout, 'status', '--porcelain')).toBe('');
  expect(git(checkout, 'rev-parse', 'HEAD')).toBe(job.headSha);
  expect(github.merge).not.toHaveBeenCalled();
  job.current = false; // Normal discovery supersedes the original repair job after publication.
  const restarted = create();
  await expect(restarted.execute(job.id, publish)).rejects.toThrow('already_attempted');
  const view = await restarted.view(job.id);
  expect(view.publication).toMatchObject({ state: 'succeeded', commitSha: publishedSha });
  const merge = await approval(view.merge);
  const merged = await submit('merge', merge);
  expect(merged.status).toBe(201);
  expect(await merged.json()).toMatchObject({ state: 'succeeded', commitSha: mergedSha });
  await expect(restarted.execute(job.id, merge)).rejects.toThrow('already_attempted');
  expect(github.merge).toHaveBeenCalledExactlyOnceWith(job, merge, 'squash');
  expect((await restarted.view(job.id)).checks).toMatchObject([{ status: 'passed' }, { status: 'passed' }]);
  const db = new DatabaseSync(join(root, '.tywin', 'publication', 'operations.sqlite'), { readOnly: true });
  try {
    expect(db.prepare('SELECT kind FROM audit ORDER BY seq').all().map(({ kind }) => kind)).toEqual([
      'publish.approved_for_submission', 'publish.succeeded', 'merge.approved_for_submission', 'merge.succeeded',
    ]);
  } finally { db.close(); }
});

test('keeps failed, pending, stale, unavailable or unprotected revisions out of merge', async () => {
  const { github, status, submit, live } = fixture();
  const original = await approval((await status()).publish);
  const merge: MergeApproval = { action: 'merge', baseRef: original.baseRef, headRef: original.headRef, baseSha: original.baseSha, headSha: publishedSha };
  expect(await (await submit('merge', merge)).json()).toMatchObject({ error: 'publication_not_confirmed' });
  expect((await submit('publish', original)).status).toBe(201);
  for (const check of ['failed', 'pending', 'stale', 'unavailable'] satisfies PublicationCheck['status'][]) {
    github.checks.mockResolvedValueOnce([{ ...required[0], status: 'passed' }, { ...required[1], status: check }]);
    expect(await (await submit('merge', merge)).json()).toMatchObject({ error: `checks_${check}` });
  }
  github.mergeable.mockResolvedValueOnce(false);
  expect(await (await submit('merge', merge)).json()).toMatchObject({ error: 'branch_protection_blocked' });
  live.baseSha = 'e'.repeat(40);
  expect(await (await submit('merge', merge)).json()).toMatchObject({ error: 'revision_stale' });
  expect(github.merge).not.toHaveBeenCalled();
});

test('preserves an uncertain write result across restarts and never retries it', async () => {
  const { create, github, job, status, submit } = fixture();
  const approved = await approval((await status()).publish);
  github.publish.mockRejectedValueOnce(new Error('github_write_uncertain'));
  const response = await submit('publish', approved);
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: 'github_write_uncertain', operation: { state: 'uncertain', commitSha: null } });
  const restarted = create();
  await expect(restarted.execute(job.id, approved)).rejects.toThrow('already_attempted');
  expect(github.publish).toHaveBeenCalledTimes(1);
});
