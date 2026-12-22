import { createHash } from 'node:crypto';
import { closeSync, fstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { openArtifact } from './api-artifacts.ts';
import { commitSha, repositoryName } from './github.ts';
import { readPublicationConfig } from './publication-config.ts';
import { parsePublicationApproval } from './publication.ts';
import type { PublishHandoff } from './publication-contract.ts';
import { validRunId } from './recovery.ts';

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = () => new Error('Invalid approval file. Download a new copy from Repair Review.');
function handoff(value: unknown): PublishHandoff {
  if (!object(value) || Object.keys(value).length !== 7) throw invalid();
  const { version, jobId, repository, repositoryId, prNumber, runId, approval } = value;
  if (version !== 1 || !positive(jobId) || typeof repository !== 'string' || repositoryName(repository) !== repository ||
      !positive(repositoryId) || !positive(prNumber) || typeof runId !== 'string' || !validRunId(runId) || !object(approval)) throw invalid();
  const parsed = parsePublicationApproval('publish', approval);
  if (parsed.action !== 'publish') throw invalid();
  return { version, jobId, repository, repositoryId, prNumber, runId, approval: parsed };
}

const refusals = new Set(['unauthorized', 'approval_required', 'invalid_approval', 'approval_mismatch', 'revision_stale', 'already_attempted',
  'publication_disabled', 'repair_not_verified', 'repair_artifact_invalid', 'repository_not_authorized', 'github_unavailable']);
const uncertain = 'Publication result is unknown. Refresh Repair Review and reconcile with GitHub. Do not resubmit.';

export async function approveCommit(input: unknown, { port, bearer, secret }: { port: number; bearer: string; secret: string },
    terminal: { confirm: (prompt: string) => Promise<string>; print: (message: string) => void }, request = fetch) {
  const reviewed = handoff(input);
  if (!positive(port) || port > 65535 || !bearer || !/^[a-f0-9]{64}$/.test(secret)) throw new Error('Missing or invalid local API credentials or port.');
  const url = `http://127.0.0.1:${port}/api/jobs/${reviewed.jobId}`;
  const options = { headers: { Authorization: `Bearer ${bearer}` }, redirect: 'error' as const };
  async function read(suffix = '') {
    const response = await request(`${url}${suffix}`, { ...options, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) {
      const contents = await response.json().catch(() => null);
      const code = refusals.has(contents?.error) ? contents.error : `HTTP ${response.status}`;
      throw new Error(`Local API refused the review check (${code}). No write was sent.`);
    }
    return response;
  }
  const { job } = await (await read()).json();
  const { approval } = reviewed;
  if (job?.id !== reviewed.jobId || job.repository !== reviewed.repository || job.repositoryId !== reviewed.repositoryId ||
      job.number !== reviewed.prNumber || job.runId !== reviewed.runId || !job.current || job.status !== 'repaired' ||
      job.baseSha !== approval.baseSha || job.headSha !== approval.headSha) throw new Error('The job or revision no longer matches the approval file. No write was sent.');
  const view = await (await read('/publication')).json();
  if (view?.jobId !== reviewed.jobId || view.publication || view.publish?.eligible !== true) {
    const code = view?.publication ? 'already_attempted' : view?.publish?.error;
    throw new Error(`Publication is not eligible (${refusals.has(code) ? code : 'review required'}). No write was sent.`);
  }
  if (!Object.entries(approval).every(([key, value]) => view.publish.approval?.[key] === value)) {
    throw new Error('The live revision or digest no longer matches the approval file. No write was sent.');
  }
  const patch = await (await read('/diff')).text();
  if (!patch || createHash('sha256').update(patch).digest('hex') !== approval.patchSha256) {
    throw new Error('The verified diff does not match the approval file. No write was sent.');
  }
  const target = `${reviewed.repository}#${reviewed.prNumber}`;
  const phrase = `COMMIT ${target}`;
  terminal.print(`${target} → ${approval.headRef}\nBase: ${approval.baseRef} @ ${approval.baseSha}\nHead: ${approval.headSha}\nPatch SHA-256: ${approval.patchSha256}`);
  if (await terminal.confirm(`Type ${phrase} to publish this exact repair (anything else cancels): `) !== phrase) {
    terminal.print('Cancelled. No write was sent.');
    return false;
  }
  terminal.print('Submitting once. Do not retry if the result is unknown.');
  let response: Response;
  let result;
  try {
    response = await request(`${url}/publication/publish`, { ...options, signal: AbortSignal.timeout(60_000), method: 'POST',
      headers: { ...options.headers, 'Content-Type': 'application/json', 'X-Tywin-Approval': secret }, body: JSON.stringify(approval) });
    result = await response.json();
  } catch { throw new Error(uncertain); }
  if (response.status === 201 && result?.state === 'succeeded' && result.action === 'publish' && commitSha.test(result.commitSha ?? '')) {
    terminal.print(`Committed ${result.commitSha}\nhttps://github.com/${reviewed.repository}/commit/${result.commitSha}\nRefresh publication status in Repair Review.`);
    return true;
  }
  if (result?.error === 'github_write_rejected' && result.operation?.state === 'rejected') {
    throw new Error('GitHub rejected publication. Check the API write credential, repository permissions and branch rules. Inspect the recorded result; do not resubmit.');
  }
  if (!result?.operation && refusals.has(result?.error)) throw new Error(`Publication refused (${result.error}). Refresh Repair Review for details.`);
  throw new Error(uncertain);
}

if (process.argv[1] === import.meta.filename) {
  try {
    const [file, ...other] = process.argv.slice(2);
    if (!process.stdin.isTTY || !file || other.length) throw new Error('Use an interactive terminal: npm run approve-commit -- <downloaded-approval.json>');
    const bearer = process.env.TYWIN_API_TOKEN;
    const config = process.env.TYWIN_PUBLICATION_CONFIG;
    if (!bearer || !config) throw new Error('Set TYWIN_API_TOKEN and TYWIN_PUBLICATION_CONFIG to match the running local API.');
    const artifact = openArtifact(resolve(file));
    if (!artifact) throw new Error('Cannot open the approval file.');
    let input: unknown;
    try {
      if (fstatSync(artifact.fd).size > 4096) throw new Error('Approval file is too large.');
      input = JSON.parse(readFileSync(artifact.fd, 'utf8'));
    } finally { closeSync(artifact.fd); }
    const { operatorSecret } = readPublicationConfig(resolve(config), bearer);
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      await approveCommit(input, { port: Number(process.env.TYWIN_API_PORT ?? 4317), bearer, secret: operatorSecret },
        { confirm: (prompt) => terminal.question(prompt), print: console.log });
    } finally { terminal.close(); }
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid approval JSON or publication configuration.' : error instanceof Error ? error.message : 'Publication failed.');
    process.exitCode = 1;
  }
}
