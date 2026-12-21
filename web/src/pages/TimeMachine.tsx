import { History } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api/client.ts';
import { CheckpointTimeline, NodeProgress, orderCheckpoints } from '../components/CheckpointTimeline.tsx';
import { RecoveryList } from '../components/RecoveryList.tsx';
import { Badge, EmptyState, ErrorState, KeyValue, Label, LoadingBlock, Mono, PageHeader, Panel, PanelHeader, Select } from '../components/ui.tsx';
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

  return (
    <div className="space-y-6">
      <Panel aria-label="Run history summary">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4 text-xs">
          <div><Label>Checkpoints</Label><div className="tabular mt-1.5 text-[20px] font-semibold">{ordered.length}</div></div>
          <div><Label>Workflow runs</Label><div className="tabular mt-1.5 text-[20px] font-semibold">{runs}</div></div>
          <div><Label>Resumed from checkpoint</Label><div className="tabular mt-1.5 text-[20px] font-semibold text-gold">{Math.max(0, runs - 1)}</div></div>
          <div><Label>Recorded interruptions</Label><div className="tabular mt-1.5 text-[20px] font-semibold">{recovery.data ? counts.interruptions : '—'}</div></div>
          <p className="ml-auto max-w-sm text-2xs leading-relaxed text-ink-4">
            Committed checkpoints and the latest atomic snapshot. Internal workflow state is never served; only phases and node progress.
          </p>
        </div>
      </Panel>

      {ordered.length === 0 ? (
        <Panel><EmptyState icon={<History className="size-5" />} title="No checkpoints recorded">This job has no run yet, or its run has not committed a checkpoint.</EmptyState></Panel>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,420px)_1fr]">
          <Panel>
            <PanelHeader title="Checkpoint history" subtitle="Select a checkpoint to see the workflow at that moment" />
            <div className="max-h-[560px] overflow-y-auto">
              <CheckpointTimeline checkpoints={ordered} selected={index} onSelect={setSelected} />
            </div>
          </Panel>
          {view && (
            <Panel>
              <PanelHeader title={`Superstep ${view.checkpoint.superstep}`} subtitle={dateTime(view.checkpoint.createdAt)}
                actions={<Badge tone={view.checkpoint.phase === 'failed' ? 'bad' : view.checkpoint.phase === 'finished' ? 'ok' : 'muted'}>{humanize(view.checkpoint.phase)}</Badge>} />
              <div className="space-y-6 p-5">
                <div>
                  <label htmlFor="checkpoint-scrubber" className="mb-2 flex justify-between text-2xs text-ink-3">
                    <span>Checkpoint {index + 1} of {ordered.length}</span><span>{relative(view.checkpoint.createdAt)}</span>
                  </label>
                  <input id="checkpoint-scrubber" type="range" min={0} max={ordered.length - 1} value={index}
                    onChange={(event) => setSelected(Number(event.target.value))} className="w-full accent-[#D6BC87]" />
                </div>
                <div><Label>Workflow progress</Label><div className="mt-3"><NodeProgress ordered={ordered} index={index} /></div></div>
                <KeyValue items={[
                  ['Checkpoint', <Mono title={view.checkpoint.id}>{view.checkpoint.id}</Mono>],
                  ['Workflow run', <Mono title={view.workflowRunId}>{view.workflowRunId}</Mono>],
                  ['Completed nodes', <Mono>{view.checkpoint.completedNodeIds.join(', ') || '—'}</Mono>],
                  ['Next nodes', <Mono>{view.checkpoint.nextNodeIds.join(', ') || '—'}</Mono>],
                  ['Terminal', view.terminal ? `${view.terminal.status} · ${humanize(view.terminal.outcome)}` : 'Not terminal'],
                ]} />
              </div>
            </Panel>
          )}
        </div>
      )}

      <Panel>
        <PanelHeader title="Run recovery attempts" subtitle="Interruptions, resumptions and indeterminate settlements recorded in this run's event log" />
        {recovery.error && !recovery.data ? <ErrorState error={recovery.error} onRetry={recovery.reload} compact /> : <RecoveryList events={recovery.data} />}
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
        description="Durable execution history. Every committed checkpoint and every recorded interruption, read from the run's persisted artifacts. Nothing here is simulated."
        actions={<Select aria-label="Job run" value={jobId ?? ''} onChange={(event) => set('job', event.target.value)} className="w-80">
          {runJobs.length === 0 && <option value="">No job runs</option>}
          {runJobs.map((job) => <option key={job.id} value={job.id}>{job.repository}#{job.number} · job {job.id} · {shortId(job.runId)}</option>)}
        </Select>} />

      <div className="space-y-6">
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
          <PanelHeader title="Shift recovery" subtitle="Recorded interruptions and recovery attempts for a shift"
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
