/**
 * Operator command: reconcile an uncertain publication that GitHub shows was never applied.
 *
 *   TYWIN_PUBLICATION_CONFIG=~/.config/tywin/publication.json npm run reconcile-publication -- <job-id>
 *
 * Tywin never resends an uncertain write. This command reads GitHub with the read credential only. It proceeds only
 * when both the PR head and its branch still point at the exact approved head commit: createCommitOnBranch moves
 * that branch atomically, so an unmoved branch proves no Tywin commit was created. After a typed confirmation, the
 * operation is marked reconciled (its audit trail is kept), which allows one new, separately approved attempt.
 */
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { repositoryName } from './github.ts';
import { readPublicationConfig } from './publication-config.ts';
import { openPublicationStore } from './publication-store.ts';
import { createQueue } from './queue.ts';
import type { Job } from './queue-contract.ts';

export async function reconcilePublication(root: string, job: Job, readToken: string,
    confirm: (prompt: string) => Promise<string>, print: (message: string) => void, request = fetch) {
  const store = openPublicationStore(root);
  try {
    const operation = store.get(job.id, 'publish');
    if (!operation || !['submitted', 'uncertain'].includes(operation.state)) throw new Error('This job has no uncertain publication to reconcile.');
    const { approval } = operation;
    const name = repositoryName(job.repository);
    const read = async (path: string) => {
      const response = await request(`https://api.github.com${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${readToken}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
      if (!response.ok) throw new Error(`GitHub read failed (HTTP ${response.status}). Nothing was changed.`);
      return response.json();
    };
    const pull = await read(`/repos/${name}/pulls/${job.number}`);
    const branch = await read(`/repos/${name}/branches/${encodeURIComponent(approval.headRef)}`);
    const prHead = pull?.head?.sha, branchHead = branch?.commit?.sha;
    print(`${name}#${job.number} · operation ${operation.id} (${operation.state}, requested ${operation.requestedAt})`);
    print(`Approved head: ${approval.headSha}\nPR head now:   ${prHead}\nBranch ${approval.headRef} now: ${branchHead}`);
    if (pull?.head?.ref !== approval.headRef || prHead !== approval.headSha || branchHead !== approval.headSha) {
      throw new Error('GitHub has moved past the approved head. The write may have been applied; inspect the PR on GitHub. Nothing was changed.');
    }
    const phrase = `RECONCILE ${name}#${job.number}`;
    if (await confirm(`GitHub shows no Tywin commit. Type ${phrase} to mark this attempt as not applied (anything else cancels): `) !== phrase) {
      print('Cancelled. Nothing was changed.');
      return false;
    }
    store.reconcileNotApplied(operation.id, { checkedAt: new Date().toISOString(), prHead, branchHead, headRef: approval.headRef });
    print('Reconciled. Refresh Repair Review to see the repair eligible again; a new commit still needs its own approval.');
    return true;
  } finally { store.close(); }
}

if (process.argv[1] === import.meta.filename) {
  try {
    const [id, ...other] = process.argv.slice(2);
    if (!process.stdin.isTTY || !id || !/^\d+$/.test(id) || other.length) throw new Error('Use an interactive terminal: npm run reconcile-publication -- <job-id>');
    const config = process.env.TYWIN_PUBLICATION_CONFIG;
    if (!config) throw new Error('Set TYWIN_PUBLICATION_CONFIG to the publication config used for the attempt.');
    const { credentials } = readPublicationConfig(resolve(config), process.env.TYWIN_API_TOKEN ?? '');
    const root = resolve(process.env.TYWIN_STATE_ROOT ?? process.cwd());
    const queue = createQueue(root, { repository: async () => { throw new Error('offline'); }, openPulls: async () => [] } as never);
    const job = (() => { try { return queue.snapshot().jobs.find((item) => item.id === Number(id)); } finally { queue.close(); } })();
    if (!job) throw new Error('Job not found in this state root. Set TYWIN_STATE_ROOT to the workspace that ran it.');
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try { await reconcilePublication(root, job, credentials.read, (prompt) => terminal.question(prompt), console.log); }
    finally { terminal.close(); }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Reconciliation failed. Nothing was changed.');
    process.exitCode = 1;
  }
}
