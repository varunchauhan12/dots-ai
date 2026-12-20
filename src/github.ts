import type { PullRequest } from './queue-contract.ts';

const host = 'https://api.github.com';
export const commitSha = /^[a-f0-9]{40}$/;
export function repositoryName(name: string) {
  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name)) throw new Error('invalid_github_repository');
  return name.toLowerCase();
}

export interface GitHub {
  repository(name: string): Promise<{ id: number; name: string }>;
  openPulls(name: string, repositoryId: number): Promise<PullRequest[]>;
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function githubClient(token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN, request = fetch): GitHub {
  async function get(url: URL) {
    const response = await request(url, { headers: { Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2026-03-10', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`github_http_${response.status}`);
    return response;
  }
  return {
    async repository(input) {
      const name = repositoryName(input);
      const data = await (await get(new URL(`/repos/${name}`, host))).json();
      if (!positive(data?.id) || data.full_name?.toLowerCase() !== name) throw new Error('github_repository_identity_mismatch');
      return { id: data.id, name };
    },
    async openPulls(input, repositoryId) {
      const name = repositoryName(input);
      const path = `/repos/${name}/pulls`;
      const pulls = new Map<number, PullRequest>();
      for (let page = 1; page <= 100; page++) {
        const response = await get(new URL(`${path}?state=open&per_page=100&sort=created&direction=asc&page=${page}`, host));
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error('invalid_github_response');
        for (const pr of data) {
          const base = pr?.base;
          const head = pr?.head;
          if (pr?.state !== 'open' || !positive(pr.number) || typeof pr.title !== 'string' || base?.repo?.id !== repositoryId ||
              !commitSha.test(base.sha ?? '') || !commitSha.test(head?.sha ?? '') || (head.repo != null && !positive(head.repo.id))) {
            throw new Error('invalid_github_pull_request');
          }
          if (pulls.has(pr.number)) throw new Error('github_discovery_changed_during_pagination');
          pulls.set(pr.number, { repositoryId, number: pr.number, title: pr.title,
            baseSha: base.sha, headSha: head.sha, headRepositoryId: head.repo?.id ?? null });
        }
        // Follow GitHub's next indication, but construct all URLs ourselves so credentials cannot leave api.github.com.
        if (!/;\s*rel="next"/.test(response.headers.get('link') ?? '')) return [...pulls.values()];
      }
      throw new Error('github_pagination_limit');
    },
  };
}
