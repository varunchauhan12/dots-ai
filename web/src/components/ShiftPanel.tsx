import { Eye, Play, RotateCcw, Square } from 'lucide-react';
import { useState } from 'react';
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
import { Badge, Button, EmptyState, Label, LiveDot, Meter, Mono, Panel, cx } from './ui.tsx';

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
    <Button variant="primary" icon={<Play className="size-3.5" />} onClick={() => setDialog('start')}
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
        <EmptyState title="No shifts yet" action={startButton}>
          A shift runs the scheduler for a fixed window: it discovers pull requests on registered repositories, repairs what it can within
          budget and publishes a morning brief.
        </EmptyState>
        {dialogs}
      </Panel>
    );
  }

  const state = view.persisted;
  const summary = summarizeShift(view, recovery);
  const now = Date.now();
  const remaining = state.deadline - now;
  const elapsed = (state.endedAt ?? Math.min(now, state.deadline)) - state.startedAt;
  const window = Math.max(1, state.deadline - state.startedAt);
  const tone = summary.condition === 'running' ? 'gold' : summary.condition === 'stopping' ? 'bad' : summary.condition === 'ended' ? 'muted' : 'neutral';

  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className={cx('grid size-8 place-items-center rounded-md border', summary.condition === 'running' ? 'border-gold-line bg-gold-soft' : 'border-line bg-raised')}>
            <LiveDot tone={summary.condition === 'running' ? 'gold' : summary.condition === 'ended' ? 'muted' : 'bad'} pulse={summary.condition === 'running'} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-medium tracking-tight text-ink">{summary.condition === 'ended' ? 'Last shift' : 'Current shift'}</span>
              <Badge tone={tone}>{summary.label}</Badge>
            </div>
            <Mono className="text-ink-3" title={state.id}>{shortId(state.id)}</Mono>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" icon={<Eye className="size-3.5" />} onClick={() => setDialog('inspect')}>Inspect</Button>
          {summary.canStop && <Button variant="danger" icon={<Square className="size-3.5" />} onClick={() => { setFailure(null); setDialog('stop'); }}>Stop</Button>}
          {summary.canResume && (
            <Button icon={<RotateCcw className="size-3.5" />} onClick={() => { setFailure(null); setDialog('resume'); }}>Resume</Button>
          )}
          {startButton}
        </div>
      </div>

      <div className="grid gap-px bg-line md:grid-cols-[1.3fr_1fr_1fr]">
        <div className="bg-surface px-5 py-4">
          <Label>Window</Label>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="tabular text-[22px] font-semibold tracking-[-0.02em]">
              {summary.condition === 'ended' ? duration(elapsed) : remaining > 0 ? duration(remaining) : 'Past deadline'}
            </span>
            <span className="text-xs text-ink-3">{summary.condition === 'ended' ? 'ran' : remaining > 0 ? 'remaining' : ''}</span>
          </div>
          <div className="mt-3"><Meter value={elapsed} max={window} tone={summary.condition === 'running' ? 'gold' : 'info'} label="Shift window elapsed" /></div>
          <div className="mt-2 text-xs text-ink-3">Started {relative(state.startedAt)} · {state.config.repositories.length} repositor{state.config.repositories.length === 1 ? 'y' : 'ies'}</div>
        </div>
        <div className="bg-surface px-5 py-4">
          <Label>Model requests</Label>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="tabular text-[22px] font-semibold tracking-[-0.02em]">{view.budget.charged}</span>
            <span className="text-xs text-ink-3">/ {view.budget.modelRequestLimit} charged</span>
          </div>
          <div className="mt-3"><Meter value={view.budget.charged} max={view.budget.modelRequestLimit} label="Model budget charged" /></div>
          <div className="mt-2 text-xs text-ink-3">{view.budget.observed} observed · {state.unobservedAttempts} attempt(s) without a count</div>
        </div>
        <div className="bg-surface px-5 py-4">
          <Label>Jobs</Label>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="tabular text-[22px] font-semibold tracking-[-0.02em]">{view.budget.selected}</span>
            <span className="text-xs text-ink-3">/ {view.budget.jobLimit} selected</span>
          </div>
          <div className="mt-3"><Meter value={view.budget.selected} max={view.budget.jobLimit} tone="info" label="Jobs selected" /></div>
          <div className="mt-2 text-xs text-ink-3">{state.discovered.length} revision(s) discovered</div>
        </div>
      </div>

      <div className="grid gap-6 border-t border-line px-5 py-4 md:grid-cols-[1.3fr_2fr]">
        <div>
          <Label>Time accounting</Label>
          <div className="mt-3"><TimingBar executionMs={state.executionMs} idleMs={state.idleMs} downtimeMs={state.downtimeMs} /></div>
        </div>
        <div className="flex items-start justify-between gap-4">
          <p className="text-xs leading-relaxed text-ink-3">{summary.detail}</p>
          <Link to={`/time-machine?shift=${encodeURIComponent(state.id)}`} className="shrink-0 text-xs text-gold hover:text-gold-bright">
            Recovery history →
          </Link>
        </div>
      </div>
      {failure && dialog === null && <p className="border-t border-line px-5 py-2.5 text-xs text-bad" role="alert">{failure}</p>}
      {dialogs}
    </Panel>
  );
}
