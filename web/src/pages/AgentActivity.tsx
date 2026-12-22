import { RotateCcw, TerminalSquare, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, streamPaths } from '../api/client.ts';
import type { Job } from '../api/types.ts';
import { SpecialistTimeline } from '../components/charts.tsx';
import { roleIdentity } from '../components/roles.tsx';
import { StreamStatus } from '../components/StreamStatus.tsx';
import { EventTerminal } from '../components/Terminal.tsx';
import { Button, Disclosure, EmptyState, InfoTip, KeyValue, Mono, PageHeader, Panel, PanelHeader, Segmented, Select, cx } from '../components/ui.tsx';
import AIToolCalls, { type ToolCallItem, type ToolCallState } from '../components/vendor/ai-tool-calls.tsx';
import { focusShift, useShifts } from '../hooks/data.tsx';
import { useEventStream } from '../hooks/useEventStream.ts';
import { useResource } from '../hooks/useResource.ts';
import { CATEGORY_LABELS, categorize, type EventCategory } from '../lib/events.ts';
import { dateTime, duration, humanize, relative, shortId } from '../lib/format.ts';
import { specialistRuns, type RecordedAttempt, type RecordedRun } from '../lib/workflow.ts';

const CATEGORIES = Object.keys(CATEGORY_LABELS) as EventCategory[];
const TOOL: Record<string, string> = { investigator: 'investigator_search', repair_engineer: 'repair_engineer', reviewer: 'reviewer' };
const VERB: Record<string, [running: string, done: string]> = {
  investigator: ['Investigating', 'Investigated'],
  repair_engineer: ['Repairing', 'Proposed a repair'],
  reviewer: ['Reviewing', 'Reviewed'],
};

/** Maps a recorded attempt onto AI Tool Calls states. Only an attempt with no finish record and no settled job is shown as running. */
function toCall(attempt: RecordedAttempt): ToolCallItem {
  const identity = roleIdentity(attempt.role);
  const [running, done] = VERB[attempt.role] ?? [identity.label, identity.label];
  const state: ToolCallState = attempt.status === 'open' ? 'input-available' : attempt.status === 'succeeded' ? 'output-available' : 'output-error';
  const took = attempt.finishedAt !== null ? duration(attempt.finishedAt - attempt.startedAt) : null;
  return {
    id: attempt.id, tool: TOOL[attempt.role] ?? attempt.role, running: `${running} · attempt ${attempt.attempt}`, done: `${done} · attempt ${attempt.attempt}`,
    detail: attempt.artifact ?? undefined, state,
    result: took ? `${took}` : undefined,
    error: attempt.status === 'unfinished' ? 'No finish recorded' : humanize(attempt.status),
  };
}

function RunCard({ run, job }: { run: RecordedRun; job: Job | undefined }) {
  const roles = [...new Set(run.attempts.map((attempt) => attempt.role))];
  return (
    <li className="px-4 py-3.5">
      <div className="mb-2 flex items-center gap-2">
        <div className="flex -space-x-1" aria-hidden>
          {roles.map((role) => <span key={role} className={cx('size-2 rounded-full ring-2 ring-surface', roleIdentity(role).bar)} />)}
        </div>
        {run.jobId !== null
          ? <Link to={`/repairs/${run.jobId}`} className="min-w-0 truncate text-[13px] text-ink hover:text-gold">{job?.title ?? `${run.repository ?? 'job'}#${run.prNumber ?? run.jobId}`}</Link>
          : <span className="text-[13px] text-ink">Run {shortId(run.runId)}</span>}
        <span className="ml-auto shrink-0 text-2xs text-ink-4" title={dateTime(run.lastAt)}>{relative(run.lastAt)}</span>
      </div>
      <div className="mb-1 flex items-center gap-1.5 text-2xs text-ink-4">
        <Mono>{run.repository?.split('/').at(-1)}#{run.prNumber}</Mono><span>·</span><Mono title={run.runId}>{shortId(run.runId)}</Mono>
      </div>
      <AIToolCalls className="max-w-none gap-1" calls={run.attempts.map(toCall)} />
    </li>
  );
}

export function AgentActivity() {
  const [params, setParams] = useSearchParams();
  const shifts = useShifts();
  const jobs = useResource('jobs:all', () => api.jobs(), { intervalMs: 15_000 });
  const jobParam = params.get('job');
  const mode = jobParam ? 'job' : 'shift';
  const shiftId = params.get('shift') ?? focusShift(shifts.data)?.persisted.id ?? null;
  const jobId = jobParam && /^\d+$/.test(jobParam) ? Number(jobParam) : null;
  const url = mode === 'job' ? (jobId ? streamPaths.job(jobId) : null) : shiftId ? streamPaths.shift(shiftId) : null;
  const stream = useEventStream(url);
  const [hidden, setHidden] = useState<Set<EventCategory>>(new Set());

  const counts = useMemo(() => {
    const result = Object.fromEntries(CATEGORIES.map((category) => [category, 0])) as Record<EventCategory, number>;
    for (const event of stream.events) result[categorize(event)]++;
    return result;
  }, [stream.events]);
  const visible = useMemo(() => hidden.size ? stream.events.filter((event) => !hidden.has(categorize(event))) : stream.events, [stream.events, hidden]);
  const runs = useMemo(() => specialistRuns(stream.events), [stream.events]);
  const runJobs = (jobs.data ?? []).filter((job) => job.runId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const jobById = new Map((jobs.data ?? []).map((job) => [job.id, job]));

  const select = (next: Record<string, string | null>) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) if (value) search.set(key, value);
    setParams(search, { replace: true });
  };
  const toggle = (category: EventCategory) => setHidden((current) => {
    const next = new Set(current);
    if (next.has(category)) next.delete(category); else next.add(category);
    return next;
  });
  const viewedShift = shifts.data?.find((view) => view.persisted.id === shiftId);
  // The cursor marks a stream that can still grow: a running shift or a job that is executing now.
  const active = mode === 'job' ? jobs.data?.find((job) => job.id === jobId)?.status === 'running'
    : viewedShift?.process === 'running_here' && viewedShift.persisted.endedAt === undefined;
  const source = mode === 'job' ? `job ${jobId ?? '—'} · run events` : `${shiftId ?? '—'} · shift events`;

  return (
    <div>
      <PageHeader title="Agent Activity"
        description={<span className="inline-flex items-center gap-1.5">Persisted scheduler, workflow, checkpoint and specialist events
          <InfoTip>A live, read-only stream. Lines are formatted from structured records; Tywin does not expose shell output or command execution. Events that were already recorded when you opened this page are marked as history and never replayed as typing.</InfoTip></span>}
        actions={<StreamStatus state={stream.state} cursor={stream.cursor} reconnects={stream.reconnects} replays={stream.replays} />} />

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Panel className="flex h-[calc(100vh-200px)] min-h-[520px] flex-col overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
            <Segmented label="Stream source" value={mode}
              onChange={(value) => select(value === 'job' ? { job: String(jobId ?? runJobs[0]?.id ?? '') || null } : { shift: shiftId })}
              options={[{ value: 'shift', label: 'Shift' }, { value: 'job', label: 'Job run' }]} />
            {mode === 'shift' ? (
              <Select aria-label="Shift" value={shiftId ?? ''} onChange={(event) => select({ shift: event.target.value })} className="w-64">
                {!shifts.data?.length && <option value="">No shifts</option>}
                {shifts.data?.map((view) => (
                  <option key={view.persisted.id} value={view.persisted.id}>
                    {shortId(view.persisted.id)} · {view.persisted.endedAt !== undefined ? 'ended' : view.process === 'running_here' ? 'running' : 'unfinished'} · {relative(view.persisted.startedAt)}
                  </option>
                ))}
              </Select>
            ) : (
              <Select aria-label="Job" value={jobId ?? ''} onChange={(event) => select({ job: event.target.value })} className="w-72">
                {runJobs.length === 0 && <option value="">No job runs</option>}
                {runJobs.map((job) => <option key={job.id} value={job.id}>{job.repository}#{job.number} · job {job.id} · {job.status}</option>)}
              </Select>
            )}
            <Button size="sm" variant="ghost" className="ml-auto" icon={<RotateCcw className="size-3.5" />} disabled={!url} onClick={stream.replay}
              title="Clear the local buffer and cursor, then replay the log from its first record">Replay</Button>
          </div>
          <div className="flex flex-wrap gap-1 border-b border-line px-4 py-2" role="group" aria-label="Event categories">
            {CATEGORIES.filter((category) => counts[category] > 0 || category !== 'other').map((category) => (
              <button key={category} type="button" onClick={() => toggle(category)} aria-pressed={!hidden.has(category)}
                className={cx('inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-2xs transition-colors',
                  hidden.has(category) ? 'border-transparent text-ink-4 line-through decoration-ink-4/50' : 'border-white/[0.08] bg-raised text-ink-2 hover:text-ink')}>
                {CATEGORY_LABELS[category]} <span className="tabular text-ink-4">{counts[category]}</span>
              </button>
            ))}
          </div>
          {url ? (
            stream.state === 'unavailable' ? (
              <EmptyState icon={<TerminalSquare className="size-5" />} title="No event log yet">
                The API returns 404 until this {mode === 'job' ? 'job has a run ID' : 'shift has written events'}. The console keeps checking.
              </EmptyState>
            ) : (
              <EventTerminal events={visible} source={source} live={stream.state === 'live' && active} className="min-h-0 flex-1"
                emptyMessage={stream.events.length ? 'All events are hidden by the category filter.' : 'Waiting for events…'} />
            )
          ) : (
            <EmptyState icon={<TerminalSquare className="size-5" />} title="Nothing selected">Choose a shift or a job run to stream its events.</EmptyState>
          )}
        </Panel>

        <div className="space-y-5">
          <Panel>
            <PanelHeader title="Specialists" info="Each run's Tirion specialist attempts, from agent.attempt events in this stream. Durations come from recorded timestamps."
              actions={<div className="flex items-center gap-2.5">{['investigator', 'repair_engineer', 'reviewer'].map((role) => (
                <span key={role} className="flex items-center gap-1 text-2xs text-ink-4"><span className={cx('size-1.5 rounded-full', roleIdentity(role).bar)} />{roleIdentity(role).label.split(' ')[0]}</span>
              ))}</div>} />
            {runs.length === 0
              ? <EmptyState icon={<Users className="size-5" />} title="No specialist attempts">Specialists run only when a revision's baseline tests fail.</EmptyState>
              : <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">{runs.map((run) => <RunCard key={run.runId} run={run} job={run.jobId !== null ? jobById.get(run.jobId) : undefined} />)}</ul>}
            {runs.length > 0 && (
              <div className="border-t border-line px-4 py-2.5">
                <Disclosure summary="Attempt timeline"><SpecialistTimeline events={stream.events} /></Disclosure>
              </div>
            )}
          </Panel>
          <Panel>
            <div className="px-4 py-3">
              <Disclosure summary="Stream details" meta={<span className="tabular text-2xs text-ink-4">{stream.events.length} events</span>}>
                <KeyValue items={[
                  ['Endpoint', <Mono className="break-all text-ink-2">{url ?? '—'}</Mono>],
                  ['Events received', <span className="tabular">{stream.events.length}</span>],
                  ['Cursor (Last-Event-ID)', <Mono>{stream.cursor ?? 'start'}</Mono>],
                  ['Reconnects', <span className="tabular">{stream.reconnects}</span>],
                  ['Last transport activity', stream.lastActivityAt ? dateTime(stream.lastActivityAt) : '—'],
                  ...(stream.error ? [['Last error', <Mono className="text-bad">{stream.error}</Mono>] as [string, React.ReactNode]] : []),
                ]} />
                <p className="mt-3 text-2xs leading-relaxed text-ink-4">
                  Cursors are byte offsets in this log only. On reconnect the console sends <span className="font-mono">Last-Event-ID</span>; if the log was truncated (409) it replays from the start.
                </p>
              </Disclosure>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
