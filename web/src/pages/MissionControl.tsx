import { ArrowUpRight, CircleDashed, FileCheck2, FolderGit2, GitPullRequest, Radio, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { api, streamPaths } from '../api/client.ts';
import type { Job } from '../api/types.ts';
import { SpecialistTimeline } from '../components/charts.tsx';
import { ShiftPanel } from '../components/ShiftPanel.tsx';
import { StreamStatus } from '../components/StreamStatus.tsx';
import { EventTerminal } from '../components/Terminal.tsx';
import { EmptyState, ErrorState, JobStatusBadge, LoadingBlock, Mono, PageHeader, Panel, PanelHeader, Stat } from '../components/ui.tsx';
import AILoadingState from '../components/vendor/ai-loading.tsx';
import { RepairEvidenceStack, testRatios } from '../components/RepairStack.tsx';
import { focusShift, useRepositories, useShifts } from '../hooks/data.tsx';
import { useEventStream, useOnNewEvents } from '../hooks/useEventStream.ts';
import { useResource } from '../hooks/useResource.ts';
import { relative, shortId } from '../lib/format.ts';
import { activeJob, workflowSteps } from '../lib/workflow.ts';

const ATTENTION = new Set<Job['status']>(['needs_human_review', 'failed', 'rejected', 'interrupted']);

/** The latest verified repair's real before/after test evidence, as a Cult card stack. */
function LatestRepair({ job, count }: { job: Job; count: number }) {
  const detail = useResource(`job:${job.id}`, () => api.job(job.id));
  const data = detail.data;
  if (!data) return <LoadingBlock rows={3} label="Loading repair evidence" />;
  const { before, after } = testRatios(data);
  return (
    <Link to={`/repairs/${job.id}`} className="block rounded-lg px-2 pb-2 transition-colors hover:bg-white/[0.02]"
      aria-label={`Review the verified repair for ${job.repository}#${job.number}: ${before.pass}/${before.total} tests passed before, ${after.pass}/${after.total} after`}>
      <RepairEvidenceStack job={job} detail={data} meta={`${count} ready`} />
    </Link>
  );
}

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
  const repaired = current.filter((job) => job.status === 'repaired').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const attention = current.filter((job) => ATTENTION.has(job.status));
  const queued = current.filter((job) => job.status === 'queued');
  const recent = [...allJobs].filter((job) => job.runId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  const enabled = repositories.data?.filter((repo) => repo.enabled).length ?? 0;
  const running = shift?.process === 'running_here' && shift.persisted.endedAt === undefined;
  const active = running ? activeJob(stream.events) : null;
  const steps = active ? workflowSteps(stream.events, active.jobId) : null;

  return (
    <div className="space-y-5">
      <PageHeader title="Mission Control" />

      {shifts.error && !shifts.data ? <Panel><ErrorState error={shifts.error} onRetry={shifts.reload} /></Panel>
        : shifts.loading ? <Panel><LoadingBlock rows={4} label="Loading shifts" /></Panel>
        : <ShiftPanel view={shift} recovery={recovery.data} repositories={repositories.data ?? []} onChanged={() => { shifts.reload(); recovery.reload(); }} />}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Fleet summary" role="region">
        {[
          { label: 'Repositories', value: repositories.data ? enabled : '—', hint: repositories.data ? `${repositories.data.length} registered · ${repositories.data.length - enabled} paused` : repositories.error ? 'Unavailable' : 'Loading', icon: <FolderGit2 className="size-3.5" /> },
          { label: 'Current revisions', value: jobs.data ? current.length : '—', hint: jobs.data ? `${allJobs.length - current.length} historical rows` : jobs.error ? 'Unavailable' : 'Loading', icon: <GitPullRequest className="size-3.5" /> },
          { label: 'Verified repairs', value: jobs.data ? repaired.length : '—', hint: 'Validated, unapplied patches', icon: <ShieldCheck className="size-3.5" />, accent: true },
          { label: 'Pending work', value: jobs.data ? queued.length + attention.length : '—', hint: jobs.data ? `${queued.length} queued · ${attention.length} need attention` : 'Queued or needing attention', icon: <CircleDashed className="size-3.5" /> },
        ].map((metric) => <Panel key={metric.label} as="div"><Stat {...metric} /></Panel>)}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Panel className="flex flex-col overflow-hidden">
          <PanelHeader
            title={<span className="flex items-center gap-2"><Radio className="size-3.5 text-gold" /> Live execution</span>}
            subtitle={shiftId ? <Mono>{shortId(shiftId)}</Mono> : shifts.error && !shifts.data ? 'Waiting for the Tywin API' : undefined}
            info="Persisted scheduler, workflow, checkpoint and specialist events, streamed over SSE. Formatted for reading; not raw shell output."
            actions={shiftId && <><StreamStatus state={stream.state} reconnects={stream.reconnects} replays={stream.replays} />
              <Link to={`/activity?shift=${encodeURIComponent(shiftId)}`} className="grid size-7 place-items-center rounded-md text-ink-3 hover:bg-raised hover:text-gold" aria-label="Open in Activity"><ArrowUpRight className="size-3.5" /></Link></>}
          />
          <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
            {shiftId ? (
              <EventTerminal events={stream.events} source={`${shiftId} · shift events`} live={stream.state === "live" && running} className="h-[440px]" />
            ) : shifts.error && !shifts.data ? (
              <EmptyState icon={<Radio className="size-4" />} title="Not connected">Shift events stream here once the Tywin API is reachable again.</EmptyState>
            ) : (
              <EmptyState icon={<Radio className="size-4" />} title="Nothing is streaming">There is no shift yet. Events appear here as soon as one starts.</EmptyState>
            )}
          </div>
        </Panel>

        <div className="space-y-5">
          {steps && active && (
            <Panel aria-label="Active job">
              <PanelHeader title="Processing" subtitle={active.repository ? <Mono>{active.repository}#{active.prNumber}</Mono> : undefined} />
              <div className="px-4 pb-4"><AILoadingState steps={steps} collapseWhenDone={false} className="[&>div>div]:max-w-none" /></div>
            </Panel>
          )}
          <Panel>
            <PanelHeader title="Verified repairs" actions={<Link to="/repairs" className="text-xs text-ink-3 hover:text-gold">All</Link>} />
            {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} compact />
              : jobs.loading ? <LoadingBlock rows={3} />
              : repaired.length === 0 ? <EmptyState icon={<FileCheck2 className="size-4" />} title="No verified repairs yet">Repairs appear after a patch passes validation.</EmptyState>
              : (
                <>
                  <LatestRepair job={repaired[0]!} count={repaired.length} />
                  <ul className="border-t border-white/[0.05] py-1">
                    {repaired.slice(0, 5).map((job) => (
                      <li key={job.id}>
                        <Link to={`/repairs/${job.id}`} className="flex items-center gap-3 px-4 py-2 transition-colors hover:bg-white/[0.02]">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] text-ink">{job.title}</div>
                            <Mono className="text-2xs text-ink-4">{job.repository}#{job.number} · {relative(job.updatedAt)}</Mono>
                          </div>
                          <JobStatusBadge status={job.status} />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}
          </Panel>
          <Panel>
            <PanelHeader title="Specialists" />
            <SpecialistTimeline events={stream.events} />
          </Panel>
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        {(repositories.data?.length ?? 0) > 0 && (
          <Panel aria-label="Repositories breakdown">
            <PanelHeader title="Repositories" actions={<Link to="/repositories" className="text-xs text-ink-3 hover:text-gold">Manage</Link>} />
            {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} compact /> : (
              <div className="overflow-x-auto px-2 pb-2">
                <table className="w-full text-[13px]">
                  <thead><tr className="text-left text-2xs uppercase tracking-[0.08em] text-ink-4">
                    {['Repository', 'Monitoring', 'Current', 'Queued', 'Validated', 'Healthy', 'Needs attention'].map((label) => <th key={label} className="px-2.5 py-2 font-medium">{label}</th>)}
                  </tr></thead>
                  <tbody>
                    {repositories.data!.map((repo) => {
                      const rows = current.filter((job) => job.repositoryId === repo.id);
                      const count = (test: (job: Job) => boolean) => (jobs.data ? rows.filter(test).length : '—');
                      return (
                        <tr key={repo.id} className="border-t border-white/[0.04]">
                          <td className="px-2.5 py-2"><Link to={`/pull-requests?repository=${encodeURIComponent(repo.name)}`} className="font-mono text-[12px] text-ink hover:text-gold">{repo.name}</Link></td>
                          <td className="px-2.5 py-2 text-ink-3">{repo.enabled ? 'Enabled' : 'Paused'}</td>
                          <td className="tabular px-2.5 py-2">{jobs.data ? rows.length : '—'}</td>
                          <td className="tabular px-2.5 py-2 text-ink-2">{count((job) => job.status === 'queued')}</td>
                          <td className="tabular px-2.5 py-2 text-gold">{count((job) => job.status === 'repaired')}</td>
                          <td className="tabular px-2.5 py-2 text-ok">{count((job) => job.status === 'healthy')}</td>
                          <td className="tabular px-2.5 py-2 text-ink-2">{count((job) => ATTENTION.has(job.status))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}
        <Panel>
          <PanelHeader title="Recent results" actions={<Link to="/pull-requests" className="text-xs text-ink-3 hover:text-gold">All pull requests</Link>} />
          {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} compact />
            : jobs.loading ? <LoadingBlock rows={4} />
            : recent.length === 0 ? <EmptyState title="No jobs yet">Jobs appear when a shift runs authorized revisions.</EmptyState>
            : (
              <ul className="pb-1.5">
                {recent.map((job) => (
                  <li key={job.id} data-testid="job-row">
                    <Link to={`/repairs/${job.id}`} className="flex items-center gap-3 px-4 py-2 transition-colors hover:bg-white/[0.02]">
                      <Mono className="w-36 shrink-0 truncate text-ink-3">{job.repository.split('/')[1]}#{job.number}</Mono>
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{job.title}</span>
                      <JobStatusBadge status={job.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
        </Panel>
      </div>
    </div>
  );
}
