import { Eye, History, Play, RotateCcw, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client.ts';
import type { ExecutionEvent, Repository, ShiftView } from '../api/types.ts';
import { dateTime, duration, relative, shortId } from '../lib/format.ts';
import { explain } from '../lib/messages.ts';
import { summarizeShift } from '../lib/shift.ts';
import { Dialog } from './Dialog.tsx';
import { ShiftInspector } from './ShiftInspector.tsx';
import { StartShiftDialog } from './StartShiftDialog.tsx';
import { TimingBar } from './charts.tsx';
import { AnimatedNumber, Badge, Button, EmptyState, Label, Meter, Mono, Panel, cx } from './ui.tsx';
import { TimerDisplay, TimerIcon, TimerRoot } from './vendor/timer.tsx';

/** HH:MM:SS from milliseconds. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** Re-renders every second while `active`, so a running shift's clock is live; otherwise static. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** Cult UI Timer showing the shift's real elapsed or remaining time, derived from persisted timestamps. */
function ShiftClock({ view, running }: { view: ShiftView; running: boolean }) {
  const state = view.persisted;
  const now = useNow(running);
  const ended = state.endedAt !== undefined;
  const elapsed = (state.endedAt ?? Math.min(now, state.deadline)) - state.startedAt;
  const remaining = state.deadline - now;
  const value = ended ? elapsed : remaining > 0 ? remaining : 0;
  const caption = ended ? 'Ran for' : remaining > 0 ? 'Remaining' : 'Past deadline';
  return (
    <div>
      <Label>{caption}</Label>
      <TimerRoot variant="ghost" size="lg" loading={running} className="mt-1.5 h-auto gap-2 rounded-none px-0 py-0 text-ink" aria-label={`${caption} ${duration(value)}`}>
        <TimerIcon size="lg" loading={running} className={running ? 'text-gold' : 'text-ink-4'} />
        <TimerDisplay size="lg" time={clock(value)} className="text-[28px] font-semibold leading-none tracking-[-0.03em]" />
      </TimerRoot>
    </div>
  );
}

export function ShiftPanel({ view, recovery, repositories, onChanged }: {
  view: ShiftView | undefined;
  recovery: ExecutionEvent[] | undefined;
  repositories: Repository[];
  onChanged: () => void;
}) {
  const [dialog, setDialog] = useState<'start' | 'stop' | 'resume' | 'inspect' | null>(null);
  const [busy, setBusy] = useState<'stop' | 'resume' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function act(action: 'stop' | 'resume') {
    if (!view) return;
    setBusy(action);
    setFailure(null);
    try {
      await (action === 'stop' ? api.stopShift(view.persisted.id) : api.resumeShift(view.persisted.id));
      setDialog(null);
      onChanged();
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(null);
    }
  }

  const startButton = (
    <Button variant="primary" size="lg" icon={<Play className="size-3.5" />} onClick={() => setDialog('start')}
      disabled={view?.process === 'running_here' && view.persisted.endedAt === undefined}>
      Start shift
    </Button>
  );

  const dialogs = (
    <>
      {dialog === 'start' && (
        <StartShiftDialog repositories={repositories} onClose={() => setDialog(null)} onStarted={() => { setDialog(null); onChanged(); }} />
      )}
      {dialog === 'inspect' && view && <ShiftInspector view={view} recovery={recovery} onClose={() => setDialog(null)} />}
      {dialog === 'stop' && view && (
        <Dialog title="Stop this shift?" onClose={() => setDialog(null)} busy={busy === 'stop'}
          footer={<>
            <Button variant="ghost" onClick={() => setDialog(null)} disabled={busy === 'stop'}>Keep running</Button>
            <Button variant="danger" icon={<Square className="size-3.5" />} busy={busy === 'stop'} onClick={() => act('stop')}>Request stop</Button>
          </>}>
          <p className="text-[13px] leading-relaxed text-ink-2">
            Tywin records a cooperative stop. The scheduler finishes its current step and then ends the shift; a command already
            in flight is not killed. An unfinished shift can be resumed later under its original deadline and budgets.
          </p>
          {failure && <p className="mt-3 text-xs text-bad" role="alert">{failure}</p>}
        </Dialog>
      )}
      {dialog === 'resume' && view && (
        <Dialog title="Resume this shift?" onClose={() => setDialog(null)} busy={busy === 'resume'}
          footer={<>
            <Button variant="ghost" onClick={() => setDialog(null)} disabled={busy === 'resume'}>Cancel</Button>
            <Button variant="primary" icon={<RotateCcw className="size-3.5" />} busy={busy === 'resume'} onClick={() => act('resume')}>Resume shift</Button>
          </>}>
          <div className="space-y-3 text-[13px] leading-relaxed text-ink-2">
            {view.stopRequested ? (
              <p>A stop request is recorded for this shift. Resuming lets this server take the scheduler lock, honor the stop, record the end reason and publish the morning brief. No new repair job starts.</p>
            ) : (
              <p>This server takes the scheduler lock and continues the same shift under its original deadline ({dateTime(view.persisted.deadline)}) and budgets.
                Authorized work can launch Tirion specialists and consume up to {view.budget.remaining} more model request{view.budget.remaining === 1 ? '' : 's'}.</p>
            )}
            <p className="text-xs text-ink-3">If another local process still owns the scheduler lock, the API refuses with shift_scheduler_busy and nothing is resumed. Interrupted work keeps its run ID; completed attempts are not replayed.</p>
          </div>
          {failure && <p className="mt-3 text-xs text-bad" role="alert">{failure}</p>}
        </Dialog>
      )}
    </>
  );

  if (!view) {
    return (
      <Panel>
        <EmptyState icon={<Play className="size-4" />} title="No shifts yet" action={startButton}>
          A shift discovers pull requests, repairs what it can within budget and publishes a morning brief.
        </EmptyState>
        {dialogs}
      </Panel>
    );
  }

  const state = view.persisted;
  const summary = summarizeShift(view, recovery);
  const running = summary.condition === 'running';
  const tone = running ? 'gold' : summary.condition === 'stopping' ? 'bad' : summary.condition === 'ended' ? 'muted' : 'neutral';
  const elapsed = (state.endedAt ?? Math.min(Date.now(), state.deadline)) - state.startedAt;
  const window = Math.max(1, state.deadline - state.startedAt);

  return (
    <Panel className={cx('relative overflow-hidden', running && 'border-gold-line/50')}>
      {running && <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-gold/70 to-transparent" />}
      <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center">
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-medium text-ink">{summary.condition === 'ended' ? 'Last shift' : 'Current shift'}</span>
            <Badge tone={tone} dot>{summary.label}</Badge>
            <Mono className="text-ink-4" title={state.id}>{shortId(state.id)}</Mono>
          </div>
          <ShiftClock view={view} running={running} />
          <div className="mt-3 max-w-xs"><Meter value={elapsed} max={window} tone={running ? 'gold' : 'info'} label="Shift window elapsed" /></div>
          <div className="mt-1.5 text-2xs text-ink-4">Started {relative(state.startedAt)} · {state.config.repositories.length} repositor{state.config.repositories.length === 1 ? 'y' : 'ies'} · {duration(window)} window</div>
        </div>

        <div className="min-w-0">
          <Label>Model requests</Label>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold tracking-[-0.02em]"><AnimatedNumber value={view.budget.charged} /></span>
            <span className="text-xs text-ink-3">/ {view.budget.modelRequestLimit}</span>
          </div>
          <div className="mt-2.5"><Meter value={view.budget.charged} max={view.budget.modelRequestLimit} label="Model budget charged" /></div>
          <div className="mt-1.5 text-2xs text-ink-4">{view.budget.observed} observed{state.unobservedAttempts ? ` · ${state.unobservedAttempts} without a count` : ''}</div>
        </div>

        <div className="min-w-0">
          <Label>Jobs</Label>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold tracking-[-0.02em]"><AnimatedNumber value={view.budget.selected} /></span>
            <span className="text-xs text-ink-3">/ {view.budget.jobLimit}</span>
          </div>
          <div className="mt-2.5"><Meter value={view.budget.selected} max={view.budget.jobLimit} tone="info" label="Jobs selected" /></div>
          <div className="mt-1.5 text-2xs text-ink-4">{state.discovered.length} revision{state.discovered.length === 1 ? '' : 's'} discovered</div>
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:flex-col lg:items-stretch">
          {startButton}
          <div className="flex gap-2">
            {summary.canStop && <Button variant="danger" icon={<Square className="size-3.5" />} onClick={() => { setFailure(null); setDialog('stop'); }}>Stop</Button>}
            {summary.canResume && <Button icon={<RotateCcw className="size-3.5" />} onClick={() => { setFailure(null); setDialog('resume'); }}>Resume</Button>}
            <Button variant="ghost" icon={<Eye className="size-3.5" />} onClick={() => setDialog('inspect')}>Inspect</Button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-white/[0.05] px-5 py-3">
        <div className="min-w-[240px] flex-1"><TimingBar executionMs={state.executionMs} idleMs={state.idleMs} downtimeMs={state.downtimeMs} /></div>
        <p className="max-w-md truncate text-2xs text-ink-4" title={summary.detail}>{summary.detail}</p>
        <Link to={`/time-machine?shift=${encodeURIComponent(state.id)}`} className="inline-flex shrink-0 items-center gap-1 text-xs text-ink-3 hover:text-gold">
          <History className="size-3.5" /> Recovery history
        </Link>
      </div>
      {failure && dialog === null && <p className="border-t border-white/[0.05] px-5 py-2.5 text-xs text-bad" role="alert">{failure}</p>}
      {dialogs}
    </Panel>
  );
}
