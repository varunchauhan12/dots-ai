import { ExternalLink, GitMerge, GitPullRequestArrow, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../api/client.ts';
import type { Job, PublicationApproval, PublicationCheck, PublicationEligibility, PublicationOperation, PublishHandoff } from '../api/types.ts';
import { parseDiff } from '../lib/diff.ts';
import { Dialog } from './Dialog.tsx';
import { useResource } from '../hooks/useResource.ts';
import { patchSha256 } from '../lib/digest.ts';
import { dateTime, humanize, shortSha } from '../lib/format.ts';
import { Badge, Button, EmptyState, ErrorState, KeyValue, Label, LoadingBlock, Mono } from './ui.tsx';

type Tone = Parameters<typeof Badge>[0]['tone'];

const OPERATION_TONE: Record<PublicationOperation['state'], Tone> = { submitted: 'info', succeeded: 'ok', rejected: 'bad', uncertain: 'gold' };
const OPERATION_DETAIL: Record<PublicationOperation['state'], string> = {
  submitted: 'Publication is in progress or was interrupted before the result could be recorded. Refresh status; reconcile on GitHub if it stays here. Tywin will not resend it.',
  succeeded: 'GitHub confirmed the write.',
  rejected: 'GitHub refused the write. Check the write credential, repository permissions and branch rules before taking any further action.',
  uncertain: 'The write may or may not have reached GitHub. Check the pull request on GitHub and do not resubmit.',
};
const CHECK_TONE: Record<PublicationCheck['status'], Tone> = { passed: 'ok', failed: 'bad', pending: 'info', unavailable: 'muted', stale: 'gold' };

/** Computes the digest of the diff the operator is looking at, so it can be compared with the approval binding. */
function usePatchDigest(patch: string | undefined) {
  const [digest, setDigest] = useState<{ patch: string; value: string | null } | null>(null);
  useEffect(() => {
    if (patch === undefined) return;
    let cancelled = false;
    void patchSha256(patch).catch(() => null).then((value) => { if (!cancelled) setDigest({ patch, value }); });
    return () => { cancelled = true; };
  }, [patch]);
  return digest && digest.patch === patch ? digest.value : undefined;
}

function Checks({ checks, empty }: { checks: PublicationCheck[]; empty: string }) {
  if (checks.length === 0) return <p className="mt-2 text-xs text-ink-3">{empty}</p>;
  return (
    <ul className="mt-2 space-y-1.5">
      {checks.map((check) => (
        <li key={`${check.kind}:${check.appId}:${check.name}`} className="flex items-center gap-2 text-xs">
          <span className="text-ink-2">{check.kind === 'sonar' ? 'SonarQube' : 'CI'} · {check.name}</span>
          <Mono className="text-2xs text-ink-4" title={`GitHub App ${check.appId}`}>app {check.appId}</Mono>
          <span className="ml-auto"><Badge tone={CHECK_TONE[check.status]} dot>{check.status}</Badge></span>
        </li>
      ))}
    </ul>
  );
}

function Binding({ approval, job, digest }: { approval: PublicationApproval; job: Job; digest: string | null | undefined }) {
  const sameBase = approval.baseSha === job.baseSha;
  const sameHead = approval.headSha === job.headSha;
  const patch = approval.action === 'publish' ? approval.patchSha256 : null;
  return (
    <KeyValue items={[
      ['Base', <span><Mono title={approval.baseSha}>{approval.baseRef} @ {shortSha(approval.baseSha)}</Mono>{!sameBase && <Badge tone="bad" className="ml-2">Differs from job</Badge>}</span>],
      ['Head', <span><Mono title={approval.headSha}>{approval.headRef} @ {shortSha(approval.headSha)}</Mono>{!sameHead && <Badge tone="bad" className="ml-2">Differs from job</Badge>}</span>],
      ...(patch !== null ? [['Patch SHA-256', <span>
        <Mono title={patch}>{patch.slice(0, 16)}…</Mono>
        {digest === undefined ? null : digest === null ? <span className="ml-2 text-2xs text-ink-4">cannot verify in this browser</span>
          : digest === patch ? <Badge tone="ok" className="ml-2">Matches the diff shown</Badge>
          : <Badge tone="bad" className="ml-2">Does not match the diff shown</Badge>}
      </span>] as [string, React.ReactNode]] : []),
    ]} />
  );
}

function Eligibility({ title, icon, eligibility, job, digest }: {
  title: string; icon: React.ReactNode; eligibility: PublicationEligibility<PublicationApproval>; job: Job; digest: string | null | undefined;
}) {
  return (
    <div className="space-y-3 rounded-md border border-line px-4 py-3.5">
      <div className="flex items-center gap-2">
        <span className="text-ink-3">{icon}</span>
        <span className="text-[13px] font-medium text-ink">{title}</span>
        <span className="ml-auto">{eligibility.eligible
          ? <Badge tone="ok" dot>Eligible for approval</Badge>
          : <Badge tone="muted" dot>{humanize(eligibility.error)}</Badge>}</span>
      </div>
      {eligibility.eligible
        ? <><Label>Approval would bind</Label><Binding approval={eligibility.approval} job={job} digest={digest} /></>
        : <p className="text-xs leading-relaxed text-ink-3">{eligibility.message}</p>}
    </div>
  );
}

function Operation({ title, operation, job, digest }: { title: string; operation: PublicationOperation; job: Job; digest: string | null | undefined }) {
  const [owner, repository] = job.repository.split('/');
  const github = owner && repository && operation.action === 'publish' && operation.state === 'succeeded' && /^[a-f0-9]{40}$/.test(operation.commitSha ?? '')
    ? `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/commit/${operation.commitSha}` : null;
  return (
    <div className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink">{title}</span>
        <Badge tone={OPERATION_TONE[operation.state]} dot>{humanize(operation.state)}</Badge>
        <Mono className="ml-auto text-2xs text-ink-4" title={operation.id}>{operation.id}</Mono>
      </div>
      <p className="text-xs leading-relaxed text-ink-3">{OPERATION_DETAIL[operation.state]}</p>
      <KeyValue items={[
        ['Requested', dateTime(operation.requestedAt)],
        ['Finished', operation.finishedAt ? dateTime(operation.finishedAt) : '—'],
        ['Commit', operation.commitSha ? <Mono title={operation.commitSha}>{operation.commitSha}</Mono> : '—'],
        ...(operation.problem ? [['Problem', `${humanize(operation.problem.error)} · ${operation.problem.message}`] as [string, string]] : []),
      ]} />
      {github && <a className="inline-flex items-center gap-1.5 text-xs font-medium text-gold hover:underline" href={github} target="_blank" rel="noopener noreferrer">
        View on GitHub <ExternalLink aria-hidden className="size-3" />
      </a>}
      <div><Label>Approved binding</Label><div className="mt-2"><Binding approval={operation.approval} job={job} digest={digest} /></div></div>
      {operation.action === 'merge' && (
        <div><Label>Checks verified before merge</Label><Checks checks={operation.checks} empty="No check evidence was recorded with this merge." /></div>
      )}
    </div>
  );
}

function CommitDialog({ handoff, patch, ready, onClose, onDownload }: {
  handoff: PublishHandoff; patch: string; ready: boolean; onClose: () => void; onDownload: () => void;
}) {
  const { approval } = handoff;
  const files = parseDiff(patch).map(({ newPath }) => newPath);
  return (
    <Dialog title="Approve & Commit" subtitle="Review the exact repair before handing it off to your local terminal." onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        {ready && <a className="inline-flex items-center rounded-md bg-gold px-3 py-2 text-xs font-semibold text-black hover:bg-gold-bright"
          download={`tywin-job-${handoff.jobId}-approval.json`} href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(handoff))}`}
          onClick={onDownload}>Download approval file</a>}</>}>
      <div className="space-y-4">
        <KeyValue items={[
          ['Pull request', `${handoff.repository} #${handoff.prNumber}`], ['Target branch', <Mono>{approval.headRef}</Mono>],
          ['Base', <Mono>{approval.baseRef} @ {approval.baseSha}</Mono>], ['Head', <Mono>{approval.headSha}</Mono>],
          ['Patch SHA-256', <Mono>{approval.patchSha256}</Mono>],
        ]} />
        <div><Label>Changed files</Label><ul className="mt-2 text-xs text-ink-2">{files.map((file, index) => <li key={`${index}:${file}`}><Mono>{file}</Mono></li>)}</ul></div>
        <div><Label>Exact patch</Label><pre className="mt-2 max-h-[35vh] overflow-auto rounded-md border border-line bg-canvas p-3 text-xs text-ink-2">{patch}</pre></div>
        <p className="text-xs text-ink-3">The download contains no credentials and does not send a write. Confirm the commit in your local terminal. Nothing is merged.</p>
        {!ready && <p role="alert" className="text-xs text-bad">This approval is no longer current. Close the dialog and refresh before continuing.</p>}
      </div>
    </Dialog>
  );
}

export function PublicationPanel({ job, patch }: { job: Job; patch: string | undefined }) {
  const [review, setReview] = useState<{ handoff: PublishHandoff; patch: string } | null>(null);
  const [downloaded, setDownloaded] = useState<string | null>(null);
  // A status read may query GitHub, so it loads once per job revision and on explicit refresh, not on a timer.
  const repaired = job.status === 'repaired' && job.runId !== null;
  const view = useResource(repaired ? `publication:${job.id}:${job.runId}:${job.headSha}` : null, () => api.publication(job.id));
  const digest = usePatchDigest(patch);
  const code = view.error instanceof ApiError ? view.error.code : null;

  if (!job.runId) return <EmptyState title="Nothing to publish">This job has not started a run, so there is no repair to publish.</EmptyState>;
  if (!repaired) return <EmptyState title="Nothing to publish">Only a verified repair of the current revision can be published. This job is {humanize(job.status)}.</EmptyState>;
  if (!view.data && code === 'not_found') {
    return <EmptyState icon={<ShieldAlert className="size-5" />} title="Not available in this API server">
      This Tywin API does not serve publication or merge state. Nothing has been published or merged from this console.
    </EmptyState>;
  }
  if (!view.data && code === 'publication_disabled') {
    return <EmptyState icon={<GitPullRequestArrow className="size-5" />} title="Publication is not configured">
      Optional. This verified repair stays local and unapplied, and everything else in Tywin works without it. To commit repairs to a repository
      you can write to, set up <Mono>TYWIN_PUBLICATION_CONFIG</Mono> as described in <Mono>docs/operator-publication.md</Mono>. Never enter credentials in the browser.
    </EmptyState>;
  }
  if (view.error && !view.data) return <ErrorState error={view.error} onRetry={view.reload} compact />;
  if (!view.data) return <LoadingBlock rows={3} label="Loading publication state" />;

  const data = view.data;
  const approval = data.publish.eligible ? data.publish.approval : null;
  const eligible = job.current && job.runId !== null && data.jobId === job.id && !data.publication && !view.error && !view.refreshing &&
    approval !== null && approval.baseSha === job.baseSha && approval.headSha === job.headSha && patch !== undefined && digest === approval.patchSha256;
  const handoff: PublishHandoff | null = eligible && approval && job.runId ? {
    version: 1, jobId: job.id, repository: job.repository, repositoryId: job.repositoryId, prNumber: job.number, runId: job.runId, approval,
  } : null;
  const key = `${job.id}:${job.runId}`;
  return (
    <div>
      <div className="flex justify-end px-5 pt-4">
        <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} busy={view.refreshing} onClick={view.reload}>Refresh publication status</Button>
        {handoff && patch !== undefined && <Button size="sm" onClick={() => setReview({ handoff, patch })}>Approve &amp; Commit</Button>}
      </div>
      {view.error ? <ErrorState error={view.error} onRetry={view.reload} compact /> : null}
      {downloaded === key && handoff && <div role="status" className="space-y-2 px-5 pt-3 text-xs text-ink-3">
        <p>Awaiting local authorization. No commit has been sent by the browser.</p>
        <p>From the Tywin checkout, run <Mono>npm run approve-commit -- &quot;/path/to/downloaded-approval.json&quot;</Mono> in your terminal. After it finishes, refresh publication status here.</p>
      </div>}
      {review && <CommitDialog {...review} ready={handoff !== null && patch === review.patch && JSON.stringify(handoff) === JSON.stringify(review.handoff)}
        onClose={() => setReview(null)} onDownload={() => { setDownloaded(key); setReview(null); }} />}
      <div className="grid gap-3 px-5 pb-5 pt-3 md:grid-cols-2">
        <Eligibility title="Publish repair to the PR branch" icon={<GitPullRequestArrow className="size-3.5" />} eligibility={data.publish} job={job} digest={digest} />
        <Eligibility title="Merge pull request" icon={<GitMerge className="size-3.5" />} eligibility={data.merge} job={job} digest={digest} />
      </div>
      <div className="border-t border-line px-5 py-4">
        <Label>Required checks</Label>
        <Checks checks={data.checks} empty="No required check evidence was reported. Merge stays blocked until every configured CI and SonarQube check passes on the published commit." />
      </div>
      {(data.publication || data.merger) && (
        <div className="divide-y divide-line border-t border-line">
          {data.publication && <Operation title="Publication" operation={data.publication} job={job} digest={digest} />}
          {data.merger && <Operation title="Merge" operation={data.merger} job={job} digest={digest} />}
        </div>
      )}
      <p className="flex gap-2 border-t border-line px-5 py-3 text-2xs leading-relaxed text-ink-4">
        <ShieldCheck className="mt-px size-3 shrink-0" />
        Approve &amp; Commit prepares a local terminal handoff. Credentials never enter the browser. Review and merge the PR yourself on GitHub.
      </p>
    </div>
  );
}
