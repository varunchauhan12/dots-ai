import { ArrowUpRight, FileDiff, Radio } from 'lucide-react';
import { Link } from 'react-router';
import { api, streamPaths } from '../api/client.ts';
import type { Job } from '../api/types.ts';
import { ActivityHistogram, SpecialistTimeline } from '../components/charts.tsx';
import { JobTable } from '../components/JobTable.tsx';
import { ShiftPanel } from '../components/ShiftPanel.tsx';
import { StreamStatus } from '../components/StreamStatus.tsx';
import { EventTerminal } from '../components/Terminal.tsx';
import { EmptyState, ErrorState, JobStatusBadge, LoadingBlock, Mono, PageHeader, Panel, PanelHeader, Stat } from '../components/ui.tsx';
import { focusShift, useRepositories, useShifts } from '../hooks/data.tsx';
import { useEventStream, useOnNewEvents } from '../hooks/useEventStream.ts';
import { useResource } from '../hooks/useResource.ts';
import { relative, shortId } from '../lib/format.ts';

const ATTENTION = new Set<Job['status']>(['needs_human_review', 'failed', 'rejected', 'interrupted']);

export function MissionControl() {
  const shifts = useShifts();
  const repositories = useRepositories();
  const jobs = useResource('jobs:all', () => api.jobs(), { intervalMs: 10_000 });
  const shift = focusShift(shifts.data);
  const shiftId = shift?.persisted.id ?? null;
  const recovery = useResource(shiftId ? `shift-recovery:${shiftId}` : null, () => api.shiftRecovery(shiftId!), { intervalMs: 15_000 });
  const stream = useEventStream(shiftId ? streamPaths.shift(shiftId) : null);

  useOnNewEvents(stream.events.length, () => { shifts.reload(); jobs.reload(); recovery.reload(); });

  const allJobs = jobs.data ?? [];
  const current = allJobs.filter((job) => job.current);
  const repaired = current.filter((job) => job.status === 'repaired');
  const attention = current.filter((job) => ATTENTION.has(job.status));
  const recent = [...allJobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
  const enabled = repositories.data?.filter((repo) => repo.enabled).length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader title="Mission Control"
        description="Live state of the maintenance scheduler: the current shift, specialist activity and verified repairs, read from the local Tywin API." />

      {shifts.error && !shifts.data ? <Panel><ErrorState error={shifts.error} onRetry={shifts.reload} /></Panel>
        : shifts.loading ? <Panel><LoadingBlock rows={4} label="Loading shifts" /></Panel>
        : <ShiftPanel view={shift} recovery={recovery.data} repositories={repositories.data ?? []} onChanged={() => { shifts.reload(); recovery.reload(); }} />}

      <Panel aria-label="Fleet summary">
        <div className="grid divide-y divide-line sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
          <Stat label="Repositories" value={repositories.data ? `${enabled}` : '—'} hint={repositories.data ? `${repositories.data.length} registered · ${repositories.data.length - enabled} paused` : repositories.error ? 'Unavailable' : 'Loading'} />
          <Stat label="Current revisions" value={jobs.data ? current.length : '—'} hint={jobs.data ? `${allJobs.length - current.length} historical rows` : jobs.error ? 'Unavailable' : 'Loading'} />
          <Stat label="Verified repairs" value={jobs.data ? repaired.length : '—'} accent hint="Validated, unapplied patches" />
          <Stat label="Needs attention" value={jobs.data ? attention.length : '—'} hint="Review, failed, rejected or interrupted" />
        </div>
      </Panel>

      {(repositories.data?.length ?? 0) > 0 && (
        <Panel aria-label="Repositories breakdown">
          <PanelHeader title="By repository" subtitle="Current revisions per repository, from the queue" actions={<Link to="/repositories" className="text-xs text-ink-3 hover:text-gold">Manage</Link>} />
          {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} compact /> : (
            <table className="w-full text-[13px]">
              <thead><tr className="text-left text-2xs uppercase tracking-wide text-ink-4">
                {['Repository', 'Monitoring', 'Current', 'Queued', 'Repaired', 'Healthy', 'Needs attention'].map((label) => <th key={label} className="px-5 py-2 font-medium">{label}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-line">
                {repositories.data!.map((repo) => {
                  const rows = current.filter((job) => job.repositoryId === repo.id);
                  const count = (test: (job: Job) => boolean) => (jobs.data ? rows.filter(test).length : '—');
                  return (
                    <tr key={repo.id}>
                      <td className="px-5 py-2"><Link to={`/pull-requests?repository=${encodeURIComponent(repo.name)}`} className="font-mono text-[12px] text-ink hover:text-gold">{repo.name}</Link></td>
                      <td className="px-5 py-2 text-ink-2">{repo.enabled ? 'Enabled' : 'Paused'}</td>
                      <td className="tabular px-5 py-2">{jobs.data ? rows.length : '—'}</td>
                      <td className="tabular px-5 py-2">{count((job) => job.status === 'queued')}</td>
                      <td className="tabular px-5 py-2">{count((job) => job.status === 'repaired')}</td>
                      <td className="tabular px-5 py-2">{count((job) => job.status === 'healthy')}</td>
                      <td className="tabular px-5 py-2">{count((job) => ATTENTION.has(job.status))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Panel>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Panel className="flex min-h-[420px] flex-col overflow-hidden">
          <PanelHeader
            title={<span className="flex items-center gap-2"><Radio className="size-3.5 text-gold" /> Live execution</span>}
            subtitle={shiftId ? <>Persisted events for <Mono>{shortId(shiftId)}</Mono>, streamed over SSE</> : shifts.error && !shifts.data ? 'Waiting for the Tywin API' : 'Start a shift to stream its events'}
            actions={shiftId && <><StreamStatus state={stream.state} reconnects={stream.reconnects} replays={stream.replays} />
              <Link to={`/activity?shift=${encodeURIComponent(shiftId)}`} className="text-xs text-ink-3 hover:text-gold">Open <ArrowUpRight className="inline size-3" /></Link></>}
          />
          {shiftId ? (
            <>
              <EventTerminal events={stream.events} source={`${shiftId} · shift events`} className="min-h-[300px] flex-1 bg-canvas px-4 py-3" />
              <div className="border-t border-line px-5 py-3"><ActivityHistogram events={stream.events} /></div>
            </>
          ) : (
            shifts.error && !shifts.data
              ? <EmptyState icon={<Radio className="size-5" />} title="Not connected">Shift events stream here once the Tywin API is reachable again.</EmptyState>
              : <EmptyState icon={<Radio className="size-5" />} title="Nothing is streaming">There is no shift yet. Events appear here as soon as one starts.</EmptyState>
          )}
        </Panel>

        <div className="space-y-6">
          <Panel>
            <PanelHeader title="Specialists" subtitle="Investigator, repair engineer and reviewer attempts in this shift" />
            <SpecialistTimeline events={stream.events} />
          </Panel>
          <Panel>
            <PanelHeader title="Verified repairs" actions={<Link to="/repairs" className="text-xs text-ink-3 hover:text-gold">All</Link>} />
            {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} compact />
              : jobs.loading ? <LoadingBlock rows={3} />
              : repaired.length === 0 ? <EmptyState icon={<FileDiff className="size-5" />} title="No verified repairs yet">Repairs appear after a patch passes validation.</EmptyState>
              : (
                <ul className="divide-y divide-line">
                  {repaired.slice(0, 5).map((job) => (
                    <li key={job.id}>
                      <Link to={`/repairs/${job.id}`} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-raised">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] text-ink">{job.title}</div>
                          <Mono className="text-2xs text-ink-3">{job.repository}#{job.number} · {relative(job.updatedAt)}</Mono>
                        </div>
                        <JobStatusBadge status={job.status} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
          </Panel>
        </div>
      </div>

      <Panel>
        <PanelHeader title="Recent jobs" subtitle="Latest pull request revisions processed by the queue" actions={<Link to="/pull-requests" className="text-xs text-ink-3 hover:text-gold">All pull requests</Link>} />
        {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} compact />
          : jobs.loading ? <LoadingBlock rows={4} />
          : recent.length === 0 ? <EmptyState title="No jobs yet">Jobs are created when a shift discovers pull requests on registered repositories.</EmptyState>
          : <JobTable jobs={recent} dense />}
      </Panel>
    </div>
  );
}
