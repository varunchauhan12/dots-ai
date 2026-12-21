/**
 * Read-only view of the human-approved publication and merge state for one job.
 * See src/api/publication.ts: the write routes refuse browser requests, so no action is offered here.
 */
import { GitMerge, GitPullRequestArrow, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError } from '../api/client.ts';
import { patchSha256, publicationView, type PublicationApproval, type PublicationCheck, type PublicationEligibility, type PublicationOperation } from '../api/publication.ts';
import type { Job } from '../api/types.ts';
import { useResource } from '../hooks/useResource.ts';
import { dateTime, humanize, shortSha } from '../lib/format.ts';
import { Badge, EmptyState, ErrorState, KeyValue, Label, LoadingBlock, Mono } from './ui.tsx';

type Tone = Parameters<typeof Badge>[0]['tone'];

const OPERATION_TONE: Record<PublicationOperation['state'], Tone> = { submitted: 'info', succeeded: 'ok', rejected: 'bad', uncertain: 'gold' };
const OPERATION_DETAIL: Record<PublicationOperation['state'], string> = {
  submitted: 'The write was sent and its result is not recorded yet.',
  succeeded: 'GitHub confirmed the write.',
  rejected: 'The write was refused. Nothing was changed on GitHub.',
  uncertain: 'The write may or may not have reached GitHub. Check the pull request on GitHub before approving again.',
};
const CHECK_TONE: Record<PublicationCheck['status'], Tone> = { passed: 'ok', failed: 'bad', pending: 'info', unavailable: 'muted', stale: 'gold' };

/** Computes the digest of the diff the operator is looking at, so it can be compared with the approval binding. */
function usePatchDigest(patch: string | undefined) {
  const [digest, setDigest] = useState<{ patch: string; value: string | null } | null>(null);
  useEffect(() => {
    if (patch === undefined) return;
    let cancelled = false;
    void patchSha256(patch).then((value) => { if (!cancelled) setDigest({ patch, value }); });
    return () => { cancelled = true; };
  }, [patch]);
  return digest && digest.patch === patch ? digest.value : undefined;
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
      <div><Label>Approved binding</Label><div className="mt-2"><Binding approval={operation.approval} job={job} digest={digest} /></div></div>
    </div>
  );
}

export function PublicationPanel({ job, patch }: { job: Job; patch: string | undefined }) {
  const view = useResource(job.runId ? `publication:${job.id}:${job.runId}` : null, () => publicationView(job.id), { intervalMs: 15_000 });
  const digest = usePatchDigest(patch);
  const code = view.error instanceof ApiError ? view.error.code : null;

  if (!job.runId) return <EmptyState title="Nothing to publish">This job has not started a run, so there is no repair to publish.</EmptyState>;
  if (!view.data && code === 'not_found') {
    return <EmptyState icon={<ShieldAlert className="size-5" />} title="Not available in this API server">
      This Tywin API does not serve publication or merge state. Nothing has been published or merged from this console.
    </EmptyState>;
  }
  if (!view.data && code === 'publication_disabled') {
    return <EmptyState icon={<ShieldAlert className="size-5" />} title="Publication is not configured">
      The API supports human-approved publication, but it is not enabled on this server. Tywin will not write to GitHub for this job.
    </EmptyState>;
  }
  if (view.error && !view.data) return <ErrorState error={view.error} onRetry={view.reload} compact />;
  if (!view.data) return <LoadingBlock rows={3} label="Loading publication state" />;

  const data = view.data;
  return (
    <div>
      <div className="grid gap-3 p-5 md:grid-cols-2">
        <Eligibility title="Publish repair to the PR branch" icon={<GitPullRequestArrow className="size-3.5" />} eligibility={data.publish} job={job} digest={digest} />
        <Eligibility title="Merge pull request" icon={<GitMerge className="size-3.5" />} eligibility={data.merge} job={job} digest={digest} />
      </div>
      <div className="border-t border-line px-5 py-4">
        <Label>Required checks</Label>
        {data.checks.length === 0 ? <p className="mt-2 text-xs text-ink-3">No required checks were reported for this revision.</p> : (
          <ul className="mt-2 space-y-1.5">
            {data.checks.map((check) => (
              <li key={`${check.kind}:${check.appId}:${check.name}`} className="flex items-center gap-2 text-xs">
                <Badge tone="muted">{check.kind === 'sonar' ? 'SonarQube' : 'CI'}</Badge>
                <Mono className="text-ink-2">{check.name}</Mono>
                <span className="ml-auto"><Badge tone={CHECK_TONE[check.status]} dot>{check.status}</Badge></span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {(data.publication || data.merger) && (
        <div className="divide-y divide-line border-t border-line">
          {data.publication && <Operation title="Publication" operation={data.publication} job={job} digest={digest} />}
          {data.merger && <Operation title="Merge" operation={data.merger} job={job} digest={digest} />}
        </div>
      )}
      <p className="flex gap-2 border-t border-line px-5 py-3 text-2xs leading-relaxed text-ink-4">
        <ShieldCheck className="mt-px size-3 shrink-0" />
        Publish and merge are GitHub writes that need a separate operator approval. The API refuses them from a browser, and this console never sends
        the approval credential, so it shows eligibility and recorded results only.
      </p>
    </div>
  );
}
