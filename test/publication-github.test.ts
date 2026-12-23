import { expect, test, vi } from 'vitest';
import { publicationGitHub } from '../src/publication-github.ts';
import { parsePublicationConfig } from '../src/publication-config.ts';

const credentials = { read: 'read-fixture', publish: 'publish-fixture', merge: 'merge-fixture' };
const baseSha = 'a'.repeat(40), headSha = 'b'.repeat(40), nextSha = 'c'.repeat(40);
const revision = { baseSha, headSha, baseRef: 'main', headRef: 'topic/fix' };
const target = { repository: 'example/repo', repositoryId: 12, number: 1 };
const definitions = [{ kind: 'ci', name: 'build', appId: 1 }, { kind: 'sonar', name: 'SonarCloud Code Analysis', appId: 2 }] as const;

function fixture() {
  const transport = vi.fn<typeof fetch>();
  const client = publicationGitHub(credentials, transport);
  return { transport, client };
}

test('uses a single GitHub branch compare-and-swap mutation and verifies the returned parent', async () => {
  const { transport, client } = fixture();
  const changes = [{ path: 'src/app.ts', contents: 'Zml4Cg==' }];
  const result = { data: { createCommitOnBranch: { commit: { oid: nextSha, parents: { nodes: [{ oid: headSha }] } } } } };
  transport.mockResolvedValueOnce(Response.json(result));
  expect(await client.publish(target, revision, changes, 'operation-one')).toBe(nextSha);
  const [url, request] = transport.mock.calls[0];
  expect(String(url)).toBe('https://api.github.com/graphql');
  expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer publish-fixture' } });
  expect(JSON.parse(String(request?.body)).variables.input).toMatchObject({
    branch: { repositoryNameWithOwner: target.repository, branchName: 'topic/fix' }, expectedHeadOid: headSha,
    fileChanges: { additions: changes }, clientMutationId: 'operation-one',
  });
  expect(JSON.parse(String(request?.body)).variables.input.branch).not.toHaveProperty('refName');
  // An explicit refusal with no payload (stale head, invalid input, no permission) wrote nothing.
  transport.mockResolvedValueOnce(Response.json({ data: { createCommitOnBranch: null }, errors: [{ type: 'STALE_DATA', message: 'head changed' }] }));
  await expect(client.publish(target, revision, changes, 'operation-two')).rejects.toThrow('github_write_rejected');
  transport.mockResolvedValueOnce(Response.json({ errors: [{ message: 'invalid value for branch' }] }));
  await expect(client.publish(target, revision, changes, 'operation-three')).rejects.toThrow('github_write_rejected');
  // A payload that cannot be verified, or no answer at all, stays uncertain.
  transport.mockResolvedValueOnce(Response.json({ data: { createCommitOnBranch: { commit: { oid: nextSha, parents: { nodes: [{ oid: baseSha }] } } } } }));
  await expect(client.publish(target, revision, changes, 'operation-four')).rejects.toThrow('github_write_uncertain');
  transport.mockResolvedValueOnce(new Response('upstream timeout', { status: 502 }));
  await expect(client.publish(target, revision, changes, 'operation-five')).rejects.toThrow('github_write_uncertain');
  expect(transport).toHaveBeenCalledTimes(5);
});

test('validates repository identity, both branches and exact PR head on merge', async () => {
  const { transport, client } = fixture();
  const repo = { id: target.repositoryId, full_name: target.repository, default_branch: 'main' };
  const pr = { number: target.number, state: 'open', draft: false, head: { ref: revision.headRef, sha: headSha, repo },
    base: { ref: revision.baseRef, sha: baseSha, repo } };
  transport.mockResolvedValueOnce(Response.json(pr));
  expect(await client.pull(target)).toEqual({ ...revision, open: true, draft: false });
  transport.mockResolvedValueOnce(Response.json({ ...pr, head: { ...pr.head, repo: { ...repo, id: 14 } } }));
  await expect(client.pull(target)).rejects.toThrow('revision_stale');
  transport.mockResolvedValueOnce(Response.json({ merged: false }, { status: 409 }));
  await expect(client.merge(target, revision, 'squash')).rejects.toThrow('github_write_rejected');
  const [url, request] = transport.mock.calls[2];
  expect(String(url)).toBe('https://api.github.com/repos/example/repo/pulls/1/merge');
  expect(request).toMatchObject({ method: 'PUT', redirect: 'error', headers: { Authorization: 'Bearer merge-fixture' } });
  expect(JSON.parse(String(request?.body))).toEqual({ sha: headSha, merge_method: 'squash' });
});

test('never accepts a check from a different GitHub App, different SHA, or ambiguous rerun', async () => {
  const { transport, client } = fixture();
  const check = { name: definitions[0].name, app: { id: 1 }, head_sha: headSha, status: 'completed', conclusion: 'success' };
  for (const [runs, status] of [
    [[check], 'passed'], [[{ ...check, app: { id: 9 } }], 'unavailable'],
    [[{ ...check, status: 'in_progress' }], 'pending'], [[{ ...check, head_sha: baseSha }], 'stale'],
    [[{ ...check, conclusion: 'skipped' }], 'failed'], [[check, check], 'unavailable'],
  ] as const) {
    transport.mockResolvedValueOnce(Response.json({ check_runs: runs, total_count: runs.length }));
    expect(await client.checks(target, revision, [definitions[0]])).toEqual([{ ...definitions[0], status }]);
  }
  expect(String(transport.mock.calls[0][0])).toContain(`/commits/${headSha}/check-runs?app_id=1&check_name=build&filter=latest`);
  expect(transport.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer read-fixture' });
});

test('requires active PR protection and strict integration-pinned status checks, plus exact clean PR state', async () => {
  const { transport, client } = fixture();
  const activeRules = [{ type: 'pull_request' }, { type: 'required_status_checks', parameters: {
    strict_required_status_checks_policy: true,
    required_status_checks: definitions.map(({ name, appId }) => ({ context: name, integration_id: appId })),
  } }];
  const pullReply = (status: string, baseRefOid: string) => Response.json({ data: { repository: { pullRequest: {
    mergeStateStatus: status, baseRefOid, headRefOid: headSha,
  } } } });
  transport.mockResolvedValueOnce(Response.json([]));
  expect(await client.mergeable(target, revision, [...definitions])).toBe(false);
  transport.mockResolvedValueOnce(Response.json(activeRules)).mockResolvedValueOnce(pullReply('CLEAN', nextSha));
  expect(await client.mergeable(target, revision, [...definitions])).toBe(false);
  transport.mockResolvedValueOnce(Response.json(activeRules)).mockResolvedValueOnce(pullReply('BLOCKED', baseSha));
  expect(await client.mergeable(target, revision, [...definitions])).toBe(false);
  transport.mockResolvedValueOnce(Response.json(activeRules)).mockResolvedValueOnce(pullReply('CLEAN', baseSha));
  expect(await client.mergeable(target, revision, [...definitions])).toBe(true);
  expect(String(transport.mock.calls[0][0])).toBe('https://api.github.com/repos/example/repo/rules/branches/main?per_page=100');
});

test('operator configuration requires separate credentials and both trusted CI and Sonar producers', () => {
  const approvalKey = Buffer.alloc(32, 1).toString('hex');
  const configured = { operatorSecret: approvalKey, credentials: { read: 'read'.repeat(8), publish: 'publish'.repeat(8), merge: 'merge'.repeat(8) },
    repositories: [{ name: target.repository, repositoryId: target.repositoryId, baseRef: 'main', headPrefix: 'topic/', checks: definitions, mergeMethod: 'merge' }] };
  expect(parsePublicationConfig(configured, []).policies.get(target.repository)).toMatchObject({ repositoryId: 12 });
  expect(() => parsePublicationConfig(configured, [configured.credentials.publish])).toThrow('invalid_publication_config');
  expect(() => parsePublicationConfig({ ...configured, credentials: { ...configured.credentials, read: configured.credentials.publish } }, []))
    .toThrow('invalid_publication_config');
  expect(() => parsePublicationConfig({ ...configured, repositories: [{ ...configured.repositories[0], checks: [definitions[0], definitions[0]] }] }, []))
    .toThrow('invalid_publication_config');
});
