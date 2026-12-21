import { Check, Copy, RotateCcw, TerminalSquare } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, streamPaths } from '../api/client.ts';
import { SpecialistTimeline } from '../components/charts.tsx';
import { StreamStatus } from '../components/StreamStatus.tsx';
import { EventTerminal } from '../components/Terminal.tsx';
import { Button, EmptyState, KeyValue, Mono, PageHeader, Panel, PanelHeader, Select, cx } from '../components/ui.tsx';
import { focusShift, useShifts } from '../hooks/data.tsx';
import { useEventStream } from '../hooks/useEventStream.ts';
import { useResource } from '../hooks/useResource.ts';
import { CATEGORY_LABELS, categorize, plainLine, type EventCategory } from '../lib/events.ts';
import { dateTime, relative, shortId } from '../lib/format.ts';

const CATEGORIES = Object.keys(CATEGORY_LABELS) as EventCategory[];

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
  const [copied, setCopied] = useState(false);

  const counts = useMemo(() => {
    const result = Object.fromEntries(CATEGORIES.map((category) => [category, 0])) as Record<EventCategory, number>;
    for (const event of stream.events) result[categorize(event)]++;
    return result;
  }, [stream.events]);
  const visible = useMemo(() => hidden.size ? stream.events.filter((event) => !hidden.has(categorize(event))) : stream.events, [stream.events, hidden]);
  const runJobs = (jobs.data ?? []).filter((job) => job.runId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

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
  const source = mode === 'job' ? `job ${jobId ?? '—'} · run events` : `${shiftId ?? '—'} · shift events`;

  return (
    <div>
      <PageHeader title="Agent Activity"
        description="Live, read-only stream of persisted scheduler, workflow, checkpoint and specialist events. Lines are formatted from structured records; Tywin does not expose shell output or command execution." />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Panel className="flex h-[calc(100vh-220px)] min-h-[520px] flex-col overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
            <div className="flex rounded-md border border-line p-0.5" role="group" aria-label="Stream source">
              {(['shift', 'job'] as const).map((value) => (
                <button key={value} type="button" aria-pressed={mode === value}
                  onClick={() => select(value === 'job' ? { job: String(jobId ?? runJobs[0]?.id ?? '') || null } : { shift: shiftId })}
                  className={cx('h-6 rounded px-2.5 text-xs transition-colors', mode === value ? 'bg-raised text-ink' : 'text-ink-3 hover:text-ink-2')}>
                  {value === 'shift' ? 'Shift' : 'Job run'}
                </button>
              ))}
            </div>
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
            <div className="ml-auto"><StreamStatus state={stream.state} cursor={stream.cursor} reconnects={stream.reconnects} replays={stream.replays} /></div>
          </div>
          <div className="flex flex-wrap gap-1.5 border-b border-line px-5 py-2.5" role="group" aria-label="Event categories">
            {CATEGORIES.filter((category) => counts[category] > 0 || category !== 'other').map((category) => (
              <button key={category} type="button" onClick={() => toggle(category)} aria-pressed={!hidden.has(category)}
                className={cx('inline-flex h-6 items-center gap-1.5 rounded border px-2 text-2xs transition-colors',
                  hidden.has(category) ? 'border-line text-ink-4' : 'border-line-strong bg-raised text-ink-2')}>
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
              <EventTerminal events={visible} source={source} className="min-h-0 flex-1 bg-canvas px-4 py-3"
                emptyMessage={stream.events.length ? 'All events are hidden by the category filter.' : 'Waiting for events…'} />
            )
          ) : (
            <EmptyState icon={<TerminalSquare className="size-5" />} title="Nothing selected">Choose a shift or a job run to stream its events.</EmptyState>
          )}
        </Panel>

        <div className="space-y-6">
          <Panel>
            <PanelHeader title="Stream" actions={<>
              <Button size="sm" variant="ghost" icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} disabled={!visible.length}
                onClick={() => { void navigator.clipboard?.writeText(visible.map(plainLine).join('\n')).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1_500); }); }}>
                Copy
              </Button>
              <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} disabled={!url} onClick={stream.replay} title="Clear the local buffer and cursor, then replay the log from its first record">
                Replay
              </Button>
            </>} />
            <div className="p-5">
              <KeyValue items={[
                ['Endpoint', <Mono className="break-all text-ink-2">{url ?? '—'}</Mono>],
                ['Events received', <span className="tabular">{stream.events.length}</span>],
                ['Cursor (Last-Event-ID)', <Mono>{stream.cursor ?? 'start'}</Mono>],
                ['Reconnects', <span className="tabular">{stream.reconnects}</span>],
                ['Last transport activity', stream.lastActivityAt ? dateTime(stream.lastActivityAt) : '—'],
                ...(stream.error ? [['Last error', <Mono className="text-bad">{stream.error}</Mono>] as [string, React.ReactNode]] : []),
              ]} />
              <p className="mt-4 text-2xs leading-relaxed text-ink-4">
                Cursors are byte offsets in this log only. On reconnect the console sends <span className="font-mono">Last-Event-ID</span>; if the log was truncated (409) it replays from the start.
              </p>
            </div>
          </Panel>
          <Panel>
            <PanelHeader title="Specialist attempts" />
            <SpecialistTimeline events={stream.events} />
          </Panel>
        </div>
      </div>
    </div>
  );
}
