import { History } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api/client.ts';
import { CheckpointTimeline, NodeProgress, orderCheckpoints } from '../components/CheckpointTimeline.tsx';
import { RecoveryList } from '../components/RecoveryList.tsx';
import { Badge, Disclosure, EmptyState, ErrorState, InfoTip, KeyValue, Label, LoadingBlock, Mono, PageHeader, Panel, PanelHeader, Select, cx } from '../components/ui.tsx';
import AIStackTrace from '../components/vendor/ai-stack-trace.tsx';
import { focusShift, useShifts } from '../hooks/data.tsx';
import { useResource } from '../hooks/useResource.ts';
import { dateTime, humanize, relative, shortId } from '../lib/format.ts';
import { recoveryCounts } from '../lib/shift.ts';

function RunHistory({ jobId }: { jobId: number }) {
  const checkpoints = useResource(`checkpoints:${jobId}`, () => api.jobCheckpoints(jobId), { intervalMs: 10_000 });
  const recovery = useResource(`job-recovery:${jobId}`, () => api.jobRecovery(jobId), { intervalMs: 15_000 });
  const ordered = orderCheckpoints(checkpoints.data ?? []);
  const [selected, setSelected] = useState(-1);
  const index = selected < 0 || selected >= ordered.length ? ordered.length - 1 : selected;
  const view = ordered[index];
  const runs = new Set(ordered.map((item) => item.workflowRunId)).size;
  const counts = recoveryCounts(recovery.data);

  useEffect(() => setSelected(-1), [jobId]);

  if (checkpoints.error && !checkpoints.data) return <Panel><ErrorState error={checkpoints.error} onRetry={checkpoints.reload} /></Panel>;
  if (checkpoints.loading) return <Panel><LoadingBlock rows={6} label="Loading checkpoints" /></Panel>;

  const failedTerminal = view?.terminal && view.terminal.status === 'failed' ? view : undefined;
  const summary: [string, ReactNode, string?][] = [
    ['Checkpoints', ordered.length],
    ['Workflow runs', runs],
    ['Resumed from checkpoint', Math.max(0, runs - 1), 'text-gold'],
    ['Recorded interruptions', recovery.data ? counts.interruptions : '—', recovery.data && counts.interruptions ? 'text-bad' : undefined],
  ];

  return (
    <div className="space-y-5">
      <div aria-label="Run history summary" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line md:grid-cols-4">
        {summary.map(([label, value, tone]) => (
          <div key={label} className="bg-surface px-4 py-3">
            <div className="text-2xs uppercase tracking-[0.08em] text-ink-4">{label}</div>
            <div className={cx('tabular mt-1 text-lg font-semibold text-ink', tone)}>{value}</div>
          </div>
        ))}
      </div>

      {ordered.length === 0 ? (
        <Panel><EmptyState icon={<History className="size-5" />} title="No checkpoints recorded">This job has no run yet, or its run has not committed a checkpoint.</EmptyState></Panel>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,460px)_1fr]">
          <Panel>
            <PanelHeader title="Checkpoint history" info="Committed checkpoints, run boundaries, and the interruptions and resumptions recorded in this run's event log, in time order. Internal workflow state is never served." />
            <div className="max-h-[620px] overflow-y-auto px-3 pb-3">
              <CheckpointTimeline checkpoints={ordered} selected={index} onSelect={setSelected} recovery={recovery.data ?? []} />
            </div>
          </Panel>
          {view && (
            <div className="space-y-5 lg:sticky lg:top-16">
              <Panel>
                <PanelHeader title={`Superstep ${view.checkpoint.superstep}`} subtitle={dateTime(view.checkpoint.createdAt)}
                  actions={<Badge tone={view.checkpoint.phase === 'failed' ? 'bad' : view.checkpoint.phase === 'finished' ? 'ok' : 'muted'}>{humanize(view.checkpoint.phase)}</Badge>} />
                <div className="space-y-6 px-5 pb-5">
                  <div>
                    <label htmlFor="checkpoint-scrubber" className="mb-2 flex justify-between text-2xs text-ink-3">
                      <span>Checkpoint {index + 1} of {ordered.length}</span><span>{relative(view.checkpoint.createdAt)}</span>
                    </label>
                    <input id="checkpoint-scrubber" type="range" min={0} max={ordered.length - 1} value={index}
                      onChange={(event) => setSelected(Number(event.target.value))} className="w-full accent-[#D5BC86]" />
                  </div>
                  <div><Label>Workflow progress at this checkpoint</Label><div className="mt-3"><NodeProgress ordered={ordered} index={index} /></div></div>
                  <Disclosure summary="Checkpoint details" defaultOpen>
                    <KeyValue items={[
                      ['Checkpoint', <Mono title={view.checkpoint.id}>{view.checkpoint.id}</Mono>],
                      ['Workflow run', <Mono title={view.workflowRunId}>{view.workflowRunId}</Mono>],
                      ['Completed nodes', <Mono>{view.checkpoint.completedNodeIds.join(', ') || '—'}</Mono>],
                      ['Next nodes', <Mono>{view.checkpoint.nextNodeIds.join(', ') || '—'}</Mono>],
                      ['Terminal', view.terminal ? `${view.terminal.status} · ${humanize(view.terminal.outcome)}` : 'Not terminal'],
                    ]} />
                  </Disclosure>
                </div>
              </Panel>
              {failedTerminal?.terminal && (
                <AIStackTrace className="max-w-none" tool={`superstep ${failedTerminal.checkpoint.superstep}`}
                  error={{ name: 'Workflow ended', message: `${failedTerminal.terminal.status} · ${humanize(failedTerminal.terminal.outcome)}` }} />
              )}
            </div>
          )}
        </div>
      )}

      <Panel>
        <div className="px-4 py-3">
          <Disclosure summary="Run recovery event log" meta={<span className="tabular text-2xs text-ink-4">{recovery.data ? `${recovery.data.length} records` : ''}</span>}>
            {recovery.error && !recovery.data ? <ErrorState error={recovery.error} onRetry={recovery.reload} compact /> : <RecoveryList events={recovery.data} compact />}
          </Disclosure>
        </div>
      </Panel>
    </div>
  );
}

export function TimeMachine() {
  const [params, setParams] = useSearchParams();
  const shifts = useShifts();
  const jobs = useResource('jobs:all', () => api.jobs(), { intervalMs: 15_000 });
  const runJobs = (jobs.data ?? []).filter((job) => job.runId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const jobParam = params.get('job');
  const jobId = jobParam && /^\d+$/.test(jobParam) ? Number(jobParam) : runJobs[0]?.id ?? null;
  const shiftId = params.get('shift') ?? focusShift(shifts.data)?.persisted.id ?? null;
  const shiftRecovery = useResource(shiftId ? `shift-recovery:${shiftId}` : null, () => api.shiftRecovery(shiftId!), { intervalMs: 15_000 });
  const set = (key: string, value: string) => { const next = new URLSearchParams(params); next.set(key, value); setParams(next, { replace: true }); };

  return (
    <div>
      <PageHeader title="Time Machine"
        description={<span className="inline-flex items-center gap-1.5">Durable execution history, read from the run's persisted artifacts
          <InfoTip>Every committed checkpoint and every recorded interruption. Nothing here is simulated: a run with no recorded interruption shows none.</InfoTip></span>}
        actions={<Select aria-label="Job run" value={jobId ?? ''} onChange={(event) => set('job', event.target.value)} className="w-80">
          {runJobs.length === 0 && <option value="">No job runs</option>}
          {runJobs.map((job) => <option key={job.id} value={job.id}>{job.repository}#{job.number} · job {job.id} · {shortId(job.runId)}</option>)}
        </Select>} />

      <div className="space-y-5">
        {jobs.error && !jobs.data ? <Panel><ErrorState error={jobs.error} onRetry={jobs.reload} /></Panel>
          : jobs.loading ? <Panel><LoadingBlock rows={4} /></Panel>
          : jobId === null ? <Panel><EmptyState icon={<History className="size-5" />} title="No runs to inspect">Checkpoints appear once the queue has started a repair run.</EmptyState></Panel>
          : <>
            <div className="flex items-center gap-2 text-xs text-ink-3">
              Viewing job <Mono className="text-ink-2">{jobId}</Mono>
              <Link to={`/repairs/${jobId}`} className="text-gold hover:text-gold-bright">Repair evidence →</Link>
            </div>
            <RunHistory jobId={jobId} />
          </>}

        <Panel>
          <PanelHeader title="Shift recovery" info="Recorded interruptions and recovery attempts for a shift"
            actions={<Select aria-label="Shift" value={shiftId ?? ''} onChange={(event) => set('shift', event.target.value)} className="w-64">
              {!shifts.data?.length && <option value="">No shifts</option>}
              {shifts.data?.map((view) => <option key={view.persisted.id} value={view.persisted.id}>{shortId(view.persisted.id)} · {relative(view.persisted.startedAt)}</option>)}
            </Select>} />
          {!shiftId ? <EmptyState title="No shifts yet" />
            : shiftRecovery.error && !shiftRecovery.data ? <ErrorState error={shiftRecovery.error} onRetry={shiftRecovery.reload} compact />
            : <RecoveryList events={shiftRecovery.data} scope="shift" />}
          <p className="border-t border-line px-5 py-3 text-2xs leading-relaxed text-ink-4">
            An unfinished shift that this server has not observed is not shown as interrupted unless an interruption was recorded. Resume it from Mission Control; recovery continues from the last committed checkpoint.
          </p>
        </Panel>
      </div>
    </div>
  );
}
