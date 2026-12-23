import { commitSha, repositoryName } from './github.ts';
import type { PublicationCheck, RevisionApproval } from './publication-contract.ts';
import type { FileChange } from './publication-artifact.ts';

export type RequiredCheck = Omit<PublicationCheck, 'status'>;
export type PullTarget = { repository: string; repositoryId: number; number: number };
export type LivePull = RevisionApproval & { open: boolean; draft: boolean };
export type MergeMethod = 'merge' | 'squash' | 'rebase';
export interface PublicationGitHub {
  pull(target: PullTarget): Promise<LivePull>;
  checks(target: PullTarget, revision: RevisionApproval, required: RequiredCheck[]): Promise<PublicationCheck[]>;
  mergeable(target: PullTarget, revision: RevisionApproval, checks: RequiredCheck[]): Promise<boolean>;
  publish(target: PullTarget, revision: RevisionApproval, changes: FileChange[], operation: string): Promise<string>;
  merge(target: PullTarget, revision: RevisionApproval, method: MergeMethod): Promise<string>;
}

const host = 'https://api.github.com';
const scalarSha = (value: unknown): value is string => typeof value === 'string' && commitSha.test(value);
export function branchRef(value: unknown): value is string {
  return typeof value === 'string' && /^[\w./-]{1,255}$/.test(value) && value.split('/').every((part) =>
    part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')) && !value.includes('..') && !value.startsWith('-');
}

const pullQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { mergeStateStatus baseRefOid headRefOid } }
}`;
const publishQuery = `mutation($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid parents(first: 2) { nodes { oid } } } }
}`;

export function publicationGitHub(credentials: { read: string; publish: string; merge?: string }, fetcher = fetch): PublicationGitHub {
  async function response(path: string, token: string, method = 'GET', body?: unknown) {
    const url = new URL(path, host);
    if (url.origin !== host) throw new Error('github_unavailable');
    return fetcher(url, { method, redirect: 'error', signal: AbortSignal.timeout(15_000), headers: {
      Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
  }

  const path = (target: PullTarget) => `/repos/${repositoryName(target.repository)}`;
  const prPath = (target: PullTarget) => `${path(target)}/pulls/${target.number}`;
  async function read(url: string, body?: unknown) {
    try {
      const result = await response(url, credentials.read, body ? 'POST' : 'GET', body);
      if (!result.ok) throw new Error();
      return { data: await result.json(), hasNext: /;\s*rel="next"/.test(result.headers.get('link') ?? '') };
    } catch { throw new Error('github_unavailable'); }
  }

  async function write(url: string, token: string, method: string, body: unknown) {
    try {
      const result = await response(url, token, method, body);
      if ([401, 403, 404, 405, 409, 422].includes(result.status)) throw new Error('github_write_rejected');
      if (!result.ok) throw new Error();
      return await result.json();
    } catch (error) {
      if (error instanceof Error && error.message === 'github_write_rejected') throw error;
      throw new Error('github_write_uncertain');
    }
  }

  async function check(target: PullTarget, sha: string, definition: RequiredCheck): Promise<PublicationCheck> {
    const query = new URLSearchParams({ app_id: String(definition.appId), check_name: definition.name, filter: 'latest', per_page: '100' });
    try {
      const { data, hasNext } = await read(`${path(target)}/commits/${sha}/check-runs?${query}`);
      const runs = data?.check_runs;
      if (hasNext || !Array.isArray(runs) || data.total_count !== runs.length) return { ...definition, status: 'unavailable' };
      const matches = runs.filter((run) => run?.name === definition.name && run.app?.id === definition.appId);
      if (matches.length !== 1) return { ...definition, status: 'unavailable' };
      const [run] = matches;
      if (run.head_sha !== sha) return { ...definition, status: 'stale' };
      if (['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(run.status)) return { ...definition, status: 'pending' };
      if (run.status !== 'completed' || typeof run.conclusion !== 'string') return { ...definition, status: 'unavailable' };
      return { ...definition, status: run.conclusion === 'success' ? 'passed' : 'failed' };
    } catch { return { ...definition, status: 'unavailable' }; }
  }

  return {
    async pull(target) {
      const { data } = await read(prPath(target));
      const { base, head } = data ?? {};
      if (data?.number !== target.number || base?.repo?.id !== target.repositoryId || base.repo.full_name?.toLowerCase() !== target.repository ||
          head?.repo?.id !== target.repositoryId || head.repo.full_name?.toLowerCase() !== target.repository ||
          !branchRef(base.ref) || !branchRef(head.ref) || !branchRef(base.repo.default_branch) ||
          base.ref === head.ref || head.ref === base.repo.default_branch || !scalarSha(base.sha) || !scalarSha(head.sha) ||
          !['open', 'closed'].includes(data.state) || typeof data.draft !== 'boolean') throw new Error('revision_stale');
      return { baseSha: base.sha, headSha: head.sha, baseRef: base.ref, headRef: head.ref, open: data.state === 'open', draft: data.draft };
    },
    async checks(target, revision, required) {
      return Promise.all(required.map((definition) => check(target, revision.headSha, definition)));
    },
    async mergeable(target, revision, checks) {
      const { data: rules, hasNext } = await read(`${path(target)}/rules/branches/${encodeURIComponent(revision.baseRef)}?per_page=100`);
      if (hasNext || !Array.isArray(rules) || !rules.some((rule) => rule?.type === 'pull_request')) return false;
      const statusRules = rules.filter((rule) => rule?.type === 'required_status_checks');
      if (!statusRules.length || statusRules.some((rule) => !Array.isArray(rule.parameters?.required_status_checks))) return false;
      const required = statusRules.flatMap((rule) => rule.parameters.required_status_checks);
      const strict = statusRules.filter((rule) => rule.parameters.strict_required_status_checks_policy === true)
        .flatMap((rule) => rule.parameters.required_status_checks);
      const matches = (actual: { context?: string; integration_id?: number } | null, expected: RequiredCheck) =>
        actual?.context === expected.name && actual.integration_id === expected.appId;
      if (!required.every((check) => checks.some((definition) => matches(check, definition))) ||
          !checks.every((definition) => strict.some((check) => matches(check, definition)))) return false;
      const [owner, repo] = repositoryName(target.repository).split('/');
      const { data } = await read('/graphql', { query: pullQuery, variables: { owner, repo, number: target.number } });
      const pull = data?.data?.repository?.pullRequest;
      return !data?.errors && pull?.mergeStateStatus === 'CLEAN' && pull.baseRefOid === revision.baseSha && pull.headRefOid === revision.headSha;
    },
    async publish(target, revision, changes, operation) {
      // Atomically append to the existing ref iff it still has the approved head. No force/update-ref fallback.
      const data = await write('/graphql', credentials.publish, 'POST', { query: publishQuery, variables: { input: {
        // CommittableBranch takes the branch name, not a qualified ref; GitHub rejects `refName` before running the mutation.
        branch: { repositoryNameWithOwner: target.repository, branchName: revision.headRef },
        expectedHeadOid: revision.headSha, message: { headline: `Tywin: approved repair for PR #${target.number}`, body: `Tywin operation: ${operation}` },
        clientMutationId: operation, fileChanges: { additions: changes },
      } } });
      const commit = data?.data?.createCommitOnBranch?.commit;
      if (!data?.errors && scalarSha(commit?.oid) && commit.oid !== revision.headSha && commit.parents?.nodes?.length === 1 &&
          commit.parents.nodes[0]?.oid === revision.headSha) return commit.oid;
      // GitHub refused the mutation outright (invalid input, stale head, missing permission): it returned errors and no
      // payload, so no commit exists. createCommitOnBranch is atomic. Anything else stays uncertain and is never resent.
      if (Array.isArray(data?.errors) && data.errors.length && data?.data?.createCommitOnBranch == null) throw new Error('github_write_rejected');
      throw new Error('github_write_uncertain');
    },
    async merge(target, revision, method) {
      if (!credentials.merge) throw new Error('merge_disabled');
      const data = await write(`${prPath(target)}/merge`, credentials.merge, 'PUT', { sha: revision.headSha, merge_method: method });
      if (data?.merged === false) throw new Error('github_write_rejected');
      if (data?.merged === true && scalarSha(data.sha)) return data.sha;
      throw new Error('github_write_uncertain');
    },
  };
}
