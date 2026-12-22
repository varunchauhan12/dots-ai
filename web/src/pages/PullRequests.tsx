import { ArrowUpRight, FileDiff, GitPullRequest, History } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api/client.ts';
import { JOB_STATUSES, type Job, type JobStatus } from '../api/types.ts';
import { Dialog } from '../components/Dialog.tsx';
import { JobTable } from '../components/JobTable.tsx';
import { Badge, EmptyState, ErrorState, InfoTip, JOB_STATUS_LABEL, JobStatusBadge, KeyValue, LoadingBlock, Mono, PageHeader, Panel, Segmented, Select, cx } from '../components/ui.tsx';
import { useRepositories, useShifts } from '../hooks/data.tsx';
import { useResource } from '../hooks/useResource.ts';
import { dateTime, humanize, relative, shortId } from '../lib/format.ts';
import { revisionState, scopeNote } from '../lib/workflow.ts';

/** Summary buckets shown above the table. "Skipped" is derived from shift scope and is never an error. */
const BUCKETS = [
  { key: 'queued', label: 'Queued', match: (job: Job, skipped: boolean) => job.status === 'queued' && !skipped },
  { key: 'running', label: 'Executing', match: (job: Job) => job.status === 'running' },
  { key: 'healthy', label: 'Healthy', match: (job: Job) => job.status === 'healthy' },
  { key: 'repaired', label: 'Validated', match: (job: Job) => job.status === 'repaired' },
  { key: 'failed', label: 'Failed', match: (job: Job) => ['failed', 'rejected', 'interrupted'].includes(job.status) },
  { key: 'skipped', label: 'Skipped', match: (_job: Job, skipped: boolean) => skipped },
] as const;

const BUCKET_COLOR: Record<string, string> = { running: 'text-info', healthy: 'text-ok', repaired: 'text-gold', failed: 'text-bad' };

export function PullRequests() {
  const [params, setParams] = useSearchParams();
  const repository = params.get('repository') ?? '';
  const status = (params.get('status') ?? '') as JobStatus | '';
  const scope = params.get('scope') === 'all' ? 'all' : 'current';
  const repositories = useRepositories();
  const shifts = useShifts();
  const jobs = useResource(`jobs:${repository}:${status}`, () => api.jobs({ repository: repository || undefined, status: status || undefined }), { intervalMs: 10_000 });
  const rows = (jobs.data ?? []).filter((job) => scope === 'all' || job.current).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const [selected, setSelected] = useState<Job | null>(null);

  const counts = useMemo(() => BUCKETS.map((bucket) => ({
    ...bucket,
    count: rows.filter((job) => bucket.match(job, scopeNote(job, shifts.data)?.label === 'Skipped')).length,
  })), [rows, shifts.data]);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <div>
      <PageHeader title="Pull Requests" description={<span className="inline-flex items-center gap-1.5">Discovered revisions and their queue status
        <InfoTip>Reading this list never triggers a GitHub fetch. It reflects the last queue reconciliation. Discovery runs from Repositories or during a shift.</InfoTip></span>} />

      {jobs.data && rows.length > 0 && (
        <div className="mb-4 grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-6" aria-label="Status summary">
          {counts.map((bucket) => (
            <div key={bucket.key} className="bg-surface px-4 py-3">
              <div className="text-2xs uppercase tracking-[0.08em] text-ink-4">{bucket.label}</div>
              <div className={cx('tabular mt-1 text-lg font-semibold', bucket.count ? BUCKET_COLOR[bucket.key] ?? 'text-ink' : 'text-ink-4')}>{bucket.count}</div>
            </div>
          ))}
        </div>
      )}

      <Panel>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <Select aria-label="Repository" value={repository} onChange={(event) => set('repository', event.target.value)} className="w-52">
            <option value="">All repositories</option>
            {repositories.data?.map((repo) => <option key={repo.id} value={repo.name}>{repo.name}</option>)}
          </Select>
          <Select aria-label="Status" value={status} onChange={(event) => set('status', event.target.value)} className="w-40">
            <option value="">Any status</option>
            {JOB_STATUSES.map((value) => <option key={value} value={value}>{JOB_STATUS_LABEL[value]}</option>)}
          </Select>
          <Segmented label="Revision scope" value={scope} onChange={(value) => set('scope', value === 'all' ? 'all' : '')}
            options={[{ value: 'current', label: 'Current revisions' }, { value: 'all', label: 'Include historical' }]} />
          <span className="tabular ml-auto text-xs text-ink-4">{jobs.data ? `${rows.length} shown` : ''}</span>
        </div>
        {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} />
          : jobs.loading ? <LoadingBlock rows={5} label="Loading pull requests" />
          : rows.length === 0 ? (
            <EmptyState icon={<GitPullRequest className="size-5" />} title={repository || status ? 'No pull requests match these filters' : 'No pull requests discovered yet'}>
              {repository || status ? 'Try another repository or status.' : 'A shift discovers open pull requests on enabled repositories.'}
            </EmptyState>
          ) : <JobTable jobs={rows} showRepository={!repository} onSelect={setSelected} shifts={shifts.data} selectedId={selected?.id} />}
      </Panel>

      {selected && <RevisionDrawer job={selected} note={scopeNote(selected, shifts.data)} onClose={() => setSelected(null)} />}
    </div>
  );
}

function RevisionDrawer({ job, note, onClose }: { job: Job; note: ReturnType<typeof scopeNote>; onClose: () => void }) {
  const state = revisionState(job);
  const github = `https://github.com/${job.repository}/pull/${job.number}`;
  return (
    <Dialog variant="drawer" title={`#${job.number} · ${job.title}`} subtitle={<Mono>{job.repository}</Mono>} onClose={onClose}>
      <div className="space-y-5 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <JobStatusBadge status={job.status} />
          {!job.current && <Badge tone="muted">Historical</Badge>}
          {note && <Badge tone="muted" title={note.hint}>{note.label}</Badge>}
        </div>
        <p className="text-xs leading-relaxed text-ink-3">{note?.hint ?? state.hint}.</p>

        <section className="rounded-lg border border-line bg-canvas/60 p-4">
          <KeyValue items={[
            ['Head SHA', <Mono key="h" className="break-all text-ink">{job.headSha}</Mono>],
            ['Base SHA', <Mono key="b" className="break-all text-ink">{job.baseSha}</Mono>],
            ['Outcome', job.outcome ? humanize(job.outcome) : '—'],
            ['Run', job.runId ? <Mono key="r">{shortId(job.runId)}</Mono> : 'Not started'],
            ['Updated', <span key="u" title={job.updatedAt}>{relative(job.updatedAt)} · {dateTime(job.updatedAt)}</span>],
            ['Job ID', <Mono key="j">{job.id}</Mono>],
            ['Head repository', job.headRepositoryId === null ? 'Deleted fork' : job.headRepositoryId === job.repositoryId ? 'Same repository' : <Mono key="f">{job.headRepositoryId}</Mono>],
          ]} />
        </section>

        <div className="grid gap-2">
          <Link to={`/repairs/${job.id}`} className="flex items-center justify-between rounded-lg border border-line px-4 py-3 text-sm text-ink transition-colors hover:border-gold-line hover:bg-hover">
            <span className="flex items-center gap-2.5"><FileDiff className="size-4 text-gold" /> Open repair review</span><ArrowUpRight className="size-3.5 text-ink-4" />
          </Link>
          {job.runId && (
            <Link to={`/time-machine?job=${job.id}`} className="flex items-center justify-between rounded-lg border border-line px-4 py-3 text-sm text-ink transition-colors hover:border-gold-line hover:bg-hover">
              <span className="flex items-center gap-2.5"><History className="size-4 text-ink-3" /> Checkpoints in Time Machine</span><ArrowUpRight className="size-3.5 text-ink-4" />
            </Link>
          )}
          <a href={github} target="_blank" rel="noreferrer" className="flex items-center justify-between rounded-lg border border-line px-4 py-3 text-sm text-ink-2 transition-colors hover:bg-hover">
            <span className="flex items-center gap-2.5"><GitPullRequest className="size-4 text-ink-3" /> View on GitHub</span><ArrowUpRight className="size-3.5 text-ink-4" />
          </a>
        </div>
      </div>
    </Dialog>
  );
}
