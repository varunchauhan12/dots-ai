import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createQueue } from '../src/queue.ts';
import { createShift } from '../src/shift.ts';
import { runQueueCommand } from '../src/queue-cli.ts';
import { repairRepository } from '../src/external.ts';
import { githubClient } from '../src/github.ts';
import type { GitHub } from '../src/github.ts';
import type { JobCheckpoint, PullRequest, RepairReport, SpecialistEvent } from '../src/queue-contract.ts';
import { readJson } from '../src/recovery.ts';
import { verifyPublicationArtifact } from '../src/publication-artifact.ts';
import { launch } from './external-child.ts';

const project = join(import.meta.dirname, '..');
const childScript = join(import.meta.dirname, 'queue-child.ts');
const roots: string[] = [];
const baseSha = 'a'.repeat(40);

function git(cwd: string, ...args: string[]) {
  const run = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd, encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

function fixture() {
  const state = join(project, '.tywin');
  mkdirSync(state, { recursive: true });
  const root = mkdtempSync(join(state, 'queue-test-'));
  roots.push(root);
  return root;
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function repository(root: string, name: string, width = 3) {
  const path = join(root, name);
  mkdirSync(join(path, 'src'), { recursive: true });
  writeFileSync(join(path, 'src', 'value.ts'), `export const width = ${width};\n`);
  writeFileSync(join(path, 'src', 'value.test.ts'), "import { expect, test } from 'vitest';\nimport { width } from './value.ts';\ntest('width is three units', () => expect(width).toBe(3));\n");
  writeFileSync(join(path, 'vitest.config.ts'), "export default { test: { include: ['src/value.test.ts'] } };\n");
  writeFileSync(join(path, 'package.json'), JSON.stringify({ private: true, type: 'module', scripts: { test: 'vitest run' } }));
  git(path, 'init', '-b', 'demo');
  git(path, 'remote', 'add', 'origin', `https://github.com/example/${name}.git`);
  git(path, 'add', '--all');
  git(path, 'commit', '-m', 'Fixture source');
  const policy = join(root, `${name}.json`);
  writeFileSync(policy, JSON.stringify({ repository: path, revision: 'demo', editable: ['src/'], tests: ['test'], install: false,
    loopback: false, testTimeoutSeconds: 17, model: { requestsPerAttempt: 1 } }));
  return { policy, sha: git(path, 'rev-parse', 'HEAD') };
}

function pull(repositoryId: number, headSha: string, number = 1): PullRequest {
  return { repositoryId, headRepositoryId: repositoryId, number, title: `PR ${number}`, headSha, baseSha };
}

function fakeGithub(pulls: Record<number, PullRequest[]>): GitHub {
  return { repository: async (name) => ({ name, id: name.endsWith('/one') ? 1 : 2 }), openPulls: async (_name, id) => pulls[id] };
}

test('uses the public read-only GitHub REST contract and paginates without following remote URLs', async () => {
  const item = { number: 7, title: 'Example', state: 'open', base: { sha: baseSha, repo: { id: 1 } },
    head: { sha: 'b'.repeat(40), repo: { id: 1 } } };
  const http = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.github.com');
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('X-GitHub-Api-Version')).toBe('2026-03-10');
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
    if (url.pathname === '/repos/example/one') return Response.json({ id: 1, full_name: 'Example/One' });
    expect(url.pathname).toBe('/repos/example/one/pulls');
    expect(url.searchParams.get('state')).toBe('open');
    return url.searchParams.get('page') === '1' ? Response.json([item], { headers: { Link: '<https://elsewhere.invalid/>; rel="next"' } }) :
      Response.json([{ ...item, number: 8, head: { ...item.head, repo: null } }]);
  });
  const client = githubClient('', http);
  expect(await client.repository('Example/One')).toEqual({ id: 1, name: 'example/one' });
  expect(await client.openPulls('example/one', 1)).toMatchObject([{ number: 7, headRepositoryId: 1 }, { number: 8, headRepositoryId: null }]);
  expect(http).toHaveBeenCalledTimes(3);
});

test('discovers multiple repositories, persists jobs, deduplicates and invalidates stale revisions', async () => {
  const root = fixture();
  const one = repository(root, 'one');
  const two = repository(root, 'two');
  const pulls = { 1: [pull(1, one.sha)], 2: [{ ...pull(2, two.sha), headRepositoryId: 999 }] };
  const github = fakeGithub(pulls);
  let queue = createQueue(root, github);
  try {
    await queue.register('example/one', one.policy);
    await queue.register('example/two', two.policy);
    expect(await queue.discover()).toEqual([{ repository: 'example/one', open: 1 }, { repository: 'example/two', open: 1 }]);
    await queue.discover();
    expect((await queue.status()).jobs).toHaveLength(2);
    await queue.setEnabled('example/two', false);
    queue.close();
    queue = createQueue(root, github);
    expect((await queue.status()).repositories).toMatchObject([{ enabled: true, policy: { testTimeoutSeconds: 17 } }, { enabled: false }]);
    const [old, forked] = (await queue.status()).jobs;
    expect(forked).toMatchObject({ status: 'needs_human_review', outcome: 'untrusted_pr_head' });
    await expect(queue.work(forked.id, forked.headSha)).rejects.toThrow('repository_paused');
    pulls[1] = [pull(1, 'c'.repeat(40))];
    expect(await queue.discover()).toEqual([{ repository: 'example/one', open: 1 }]);
    await expect(queue.work(old.id, old.headSha)).rejects.toThrow('job_no_longer_current');
    expect((await queue.status()).jobs).toMatchObject([{ current: false }, { current: true }, { current: true, headSha: 'c'.repeat(40) }]);
    await queue.setEnabled('example/two', true);
    expect(await queue.work(forked.id, forked.headSha)).toMatchObject({ status: 'needs_human_review', runId: null });
  } finally { queue.close(); }
});

test('executes a healthy head once, forwards its timeout, and skips all paid workers', async () => {
  const root = fixture();
  const one = repository(root, 'one');
  const specialist = vi.fn(async () => { throw new Error('unexpected_specialist'); });
  const launcher = vi.fn(launch);
  const queue = createQueue(root, fakeGithub({ 1: [pull(1, one.sha)] }), (directory, options) =>
    repairRepository(directory, options, { launch: launcher, specialist }));
  try {
    const command = (...args: string[]) => runQueueCommand(queue, args);
    expect(await command('register', 'example/one', one.policy)).toMatchObject({ exitCode: 0 });
    expect(await command('discover')).toMatchObject({ exitCode: 0, data: [{ open: 1 }] });
    expect(await command('pause', 'example/one')).toMatchObject({ data: { enabled: false } });
    expect(await command('enable', 'example/one')).toMatchObject({ data: { enabled: true } });
    expect(await command('status')).toMatchObject({ data: { jobs: [{ status: 'queued' }] } });
    const [job] = (await queue.status()).jobs;
    expect(await command('work', '-1', one.sha)).toMatchObject({ exitCode: 2 });
    await expect(queue.work(job.id, 'c'.repeat(40))).rejects.toThrow('job_approval_mismatch');
    const completed = await command('work', String(job.id), one.sha);
    expect(completed).toMatchObject({ exitCode: 0, data: { status: 'healthy', outcome: 'already_passing' } });
    expect(await command('work', String(job.id), one.sha)).toEqual(completed);
    expect(launcher).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ timeoutSeconds: 17 }));
    expect(specialist).not.toHaveBeenCalled();
  } finally { queue.close(); }
});

test('dispatches the exact registered head through Omega during a shift without starting a model', async () => {
  const root = fixture();
  const one = repository(root, 'one');
  const specialist = vi.fn(async () => { throw new Error('unexpected_specialist'); });
  const queue = createQueue(root, fakeGithub({ 1: [pull(1, one.sha)] }), (directory, options) =>
    repairRepository(directory, options, { launch, specialist }));
  try {
    await queue.register('example/one', one.policy);
    let now = 0;
    const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
    const brief = await createShift(root, queue, clock).start({ repositories: ['example/one'], durationSeconds: 10, discoverySeconds: 2,
      authorizedPullRequests: [{ repository: 'example/one', number: 1, baseSha, headSha: one.sha }],
      jobTimeoutSeconds: 8, maxJobs: 1, maxRetries: 0, maxModelRequests: 0 });
    const [record] = brief.repositories[0].processed;
    expect(record.job).toMatchObject({ headSha: one.sha, status: 'healthy' });
    expect(specialist).not.toHaveBeenCalled();
    const dir = join(root, '.tywin', record.job.runId!);
    expect(readJson<JobCheckpoint>(join(dir, 'checkpoint.json'))).toMatchObject({ checkpoint: { phase: 'finished' }, shiftId: brief.shiftId });
    expect(readJson<RepairReport>(join(dir, 'report.json'))).toMatchObject({ job: { shiftId: brief.shiftId } });
    expect(brief.reason).toBe('duration_elapsed');
  } finally { queue.close(); }
}, 15_000);

test('rechecks live base and head inside the queue before starting an authorized shift job', async () => {
  const root = fixture();
  const one = repository(root, 'one');
  const approved = pull(1, one.sha);
  const moved = { ...approved, baseSha: 'c'.repeat(40) };
  const openPulls = vi.fn<GitHub['openPulls']>().mockResolvedValueOnce([approved]).mockResolvedValue([moved]);
  const repair = vi.fn<typeof repairRepository>();
  const queue = createQueue(root, { ...fakeGithub({}), openPulls }, repair);
  try {
    await queue.register('example/one', one.policy);
    let now = 0;
    const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
    const brief = await createShift(root, queue, clock).start({ repositories: ['example/one'], durationSeconds: 4, discoverySeconds: 2,
      authorizedPullRequests: [{ repository: 'example/one', number: 1, baseSha, headSha: one.sha }],
      jobTimeoutSeconds: 4, maxJobs: 2, maxRetries: 0, maxModelRequests: 0 });
    expect(repair).not.toHaveBeenCalled();
    expect(brief.repositories[0].processed).toMatchObject([{ outcome: 'job_no_longer_current', job: { current: false, runId: null } }]);
    expect(brief.unresolved).toContainEqual(expect.objectContaining({ job: expect.objectContaining({ baseSha: moved.baseSha }), outcome: 'pr_revision_changed' }));
    expect(openPulls).toHaveBeenCalledTimes(3);
  } finally { queue.close(); }
});

test('keeps a result as history if the PR head changes during verification', async () => {
  const root = fixture();
  const one = repository(root, 'one');
  const pulls = { 1: [pull(1, one.sha)] };
  const nextSha = 'd'.repeat(40);
  const queue = createQueue(root, fakeGithub(pulls), (directory, options) => repairRepository(directory, options, {
    async launch(command) {
      const result = await launch(command);
      pulls[1] = [pull(1, nextSha)];
      return result;
    },
    specialist: async () => { throw new Error('unexpected_specialist'); },
  }));
  try {
    await queue.register('example/one', one.policy);
    await queue.discover();
    const [job] = (await queue.status()).jobs;
    expect(await queue.work(job.id, one.sha)).toMatchObject({ status: 'healthy', current: false });
    expect((await queue.status()).jobs).toMatchObject([{ current: false }, { headSha: nextSha, status: 'queued', current: true }]);
  } finally { queue.close(); }
});

test('resumes a killed shift under its original run and charges completed specialist work once', async () => {
  const root = fixture();
  const one = repository(root, 'one', 2);
  const rows = [pull(1, one.sha)];
  writeFileSync(join(root, 'pulls.json'), JSON.stringify(rows));
  const queue = createQueue(root, fakeGithub({ 1: rows }));
  try {
    await queue.register('example/one', one.policy);
    const child = fork(childScript, ['shift-crash'], { cwd: root, execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let diagnostics = '';
    child.stderr!.on('data', (chunk) => { diagnostics += chunk; });
    const closed = once(child, 'close');
    let ready: { runId: string; shiftId: string } | undefined;
    try {
      [ready] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(10_000) }), closed.then(() => [])]);
      expect(ready, diagnostics).toBeDefined();
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      expect(await closed).toEqual([null, 'SIGKILL']);
    }
    const [job] = (await queue.status()).jobs;
    await expect(queue.work(job.id, one.sha)).rejects.toThrow('job_owned_by_shift');
    const resumed = spawnSync(process.execPath, [childScript, 'shift-resume', ready!.shiftId], { cwd: root, encoding: 'utf8', timeout: 12_000 });
    expect(resumed.status, resumed.stderr).toBe(0);
    expect(JSON.parse(resumed.stdout)).toMatchObject({ shiftId: ready!.shiftId, reason: 'duration_elapsed',
      recovery: [expect.objectContaining({ kind: 'shift.recovered' }), expect.objectContaining({ kind: 'job.recovered' })],
      modelRequests: { observed: 3, budgetCharged: 3, attemptsWithoutCount: 0 },
      repositories: [{ processed: [{ job: { runId: ready!.runId, status: 'repaired' } }] }] });
  } finally { queue.close(); }
}, 25_000);

test.each(['repair', 'investigate'])('recovers a killed queue worker after %s without replaying completed specialists', async (node) => {
  const root = fixture();
  const one = repository(root, 'one', 2);
  const rows = [pull(1, one.sha)];
  writeFileSync(join(root, 'pulls.json'), JSON.stringify(rows));
  const queue = createQueue(root, fakeGithub({ 1: rows }));
  try {
    await queue.register('example/one', one.policy);
    await queue.discover();
    const [job] = (await queue.status()).jobs;
    const crash = node === 'investigate' ? 'investigator-crash' : 'crash';
    const child = fork(childScript, [crash, String(job.id), one.sha], { cwd: root, execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let diagnostics = '';
    child.stderr!.on('data', (data) => { diagnostics += data; });
    const closed = once(child, 'close');
    let ready: { runId: string; boundary?: { workflowRunId: string; checkpointId: string; completed: string[]; next: string[] } } | undefined;
    try {
      [ready] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(10_000) }), closed.then(() => [])]);
      expect(ready, diagnostics).toBeDefined();
      if (node === 'investigate') expect(ready?.boundary).toMatchObject({ completed: expect.arrayContaining(['investigate']), next: ['repair'] });
      await expect(queue.work(job.id, one.sha)).rejects.toThrow('queue_busy');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      expect(await closed).toEqual([null, 'SIGKILL']);
    }
    expect((await queue.status()).jobs).toMatchObject([{ status: 'interrupted', runId: ready!.runId }]);
    const resume = node === 'investigate' ? 'investigator-resume' : 'resume';
    const resumed = spawnSync(process.execPath, [childScript, resume, String(job.id), one.sha], { cwd: root, encoding: 'utf8', timeout: 10_000 });
    expect(resumed.status, resumed.stderr).toBe(0);
    expect(JSON.parse(resumed.stdout)).toMatchObject({ status: 'repaired', runId: ready!.runId });
    const dir = join(root, '.tywin', ready!.runId);
    const report = readJson<RepairReport>(join(dir, 'report.json'));
    const pinned = readJson<{ job: RepairReport['job']; commit: string; revision: string; workflowVersion: number }>(join(dir, 'external.json'));
    expect(pinned).toMatchObject({ workflowVersion: 2, commit: job.headSha, revision: job.headSha, job: report.job });
    expect(readJson<JobCheckpoint>(join(dir, 'checkpoint.json'))).toMatchObject({ ...report.job, runId: ready!.runId,
      checkpoint: { phase: 'finished' }, terminal: { status: 'succeeded', outcome: 'repair_validated' } });
    expect(readJson<unknown>(join(dir, 'run.json'))).toMatchObject({ version: 2, runId: ready!.runId, originalWorkflowRunId: report.originalWorkflowRunId });
    const saved = queue.snapshot();
    expect(verifyPublicationArtifact(root, saved.jobs[0], saved.repositories[0]).changes).toEqual([
      { path: 'src/value.ts', contents: Buffer.from('export const width = 3;\n').toString('base64') },
    ]);
    expect(readJson<JobCheckpoint>(join(dir, 'checkpoint.json'))).toMatchObject({ jobId: job.id, prNumber: 1, githubRepository: 'example/one' });
    expect(readJson<RepairReport>(join(dir, 'report.json'))).toMatchObject({ job: { headSha: one.sha }, diff: 'repair.diff' });
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((row) => JSON.parse(row) as SpecialistEvent);
    const agents = events.filter((event) => event.kind === 'agent.attempt.started');
    expect(agents.map((event) => event.role)).toEqual(['investigator', 'repair_engineer', 'reviewer']);
    if (ready?.boundary) {
      const index = events.findIndex((event) => event.kind === ('run.resuming' as string));
      expect(index).toBeGreaterThan(0);
      expect(events[index]).toMatchObject({ workflowRunId: ready.boundary.workflowRunId, checkpointId: ready.boundary.checkpointId });
      expect(events.slice(index).filter((event) => event.kind === 'agent.attempt.started').map(({ role }) => role)).toEqual(['repair_engineer', 'reviewer']);
    }
    expect(agents.every((event) => event.jobId === job.id && event.prNumber === 1 && event.runId === ready!.runId && event.githubRepository === 'example/one')).toBe(true);
  } finally { queue.close(); }
}, 25_000);
