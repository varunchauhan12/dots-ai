import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { Job } from '../src/queue-contract.ts';
import { openPublicationStore } from '../src/publication-store.ts';
import { reconcilePublication } from '../src/reconcile-publication.ts';

const headSha = 'b'.repeat(40), baseSha = 'a'.repeat(40);
const job: Job = { id: 8, repository: 'example/repo', repositoryId: 12, number: 2, title: 't', baseSha, headSha, headRepositoryId: 12,
  status: 'repaired', current: true, runId: 'run-11111111-1111-1111-1111-111111111111', outcome: 'repair_validated', updatedAt: new Date(0).toISOString() };
const approval = { action: 'publish' as const, baseSha, headSha, baseRef: 'main', headRef: 'demo/fix', patchSha256: 'f'.repeat(64) };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function uncertain() {
  const root = mkdtempSync(join(tmpdir(), 'tywin-reconcile-'));
  roots.push(root);
  const store = openPublicationStore(root);
  const operation = store.finish(store.begin(job, approval, []), 'uncertain', null, { error: 'github_write_uncertain', message: 'unknown' });
  store.close();
  return { root, operation };
}
const github = (branchHead: string, prHead = branchHead) => vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
  Response.json(String(url).includes('/branches/') ? { commit: { sha: branchHead } } : { head: { ref: 'demo/fix', sha: prHead } }));

test('reconciles only after GitHub shows the approved head unmoved, keeping the audit trail', async () => {
  const { root, operation } = uncertain();
  const request = github(headSha);
  const lines: string[] = [];
  expect(await reconcilePublication(root, job, 'read-token', async () => 'RECONCILE example/repo#2', (line) => lines.push(line), request)).toBe(true);
  expect(request.mock.calls.map(([url]) => String(url))).toEqual(['https://api.github.com/repos/example/repo/pulls/2', 'https://api.github.com/repos/example/repo/branches/demo%2Ffix']);
  for (const [, init] of request.mock.calls) expect(init).toMatchObject({ redirect: 'error', headers: { Authorization: 'Bearer read-token' } });
  expect(request.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  const store = openPublicationStore(root);
  try {
    expect(store.get(job.id, 'publish')).toBeNull();
    // A new, separately approved attempt is possible again; a second one cannot start while it is in flight.
    const next = store.begin(job, approval, []);
    expect(next.id).not.toBe(operation.id);
    expect(() => store.begin(job, approval, [])).toThrow('already_attempted');
  } finally { store.close(); }
});

test('refuses when GitHub moved, when cancelled, or when nothing is uncertain', async () => {
  const { root } = uncertain();
  await expect(reconcilePublication(root, job, 't', async () => 'RECONCILE example/repo#2', () => {}, github('c'.repeat(40))))
    .rejects.toThrow('may have been applied');
  await expect(reconcilePublication(root, job, 't', async () => 'RECONCILE example/repo#2', () => {}, github(headSha, 'c'.repeat(40))))
    .rejects.toThrow('may have been applied');
  expect(await reconcilePublication(root, job, 't', async () => 'yes', () => {}, github(headSha))).toBe(false);
  const store = openPublicationStore(root);
  try { expect(store.get(job.id, 'publish')?.state).toBe('uncertain'); } finally { store.close(); }
  const empty = mkdtempSync(join(tmpdir(), 'tywin-reconcile-'));
  roots.push(empty);
  await expect(reconcilePublication(empty, job, 't', async () => '', () => {}, github(headSha))).rejects.toThrow('no uncertain publication');
});
