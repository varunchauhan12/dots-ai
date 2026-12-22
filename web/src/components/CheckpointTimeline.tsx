import { Flag, GitBranch, RotateCcw, Zap } from 'lucide-react';
import { motion } from 'motion/react';
import { Fragment, type ReactNode } from 'react';
import type { CheckpointView, ExecutionEvent } from '../api/types.ts';
import { describe, isIndeterminate } from '../lib/events.ts';
import { dateTime, humanize, shortId } from '../lib/format.ts';
import { Badge, EmptyState, Label, Mono, cx } from './ui.tsx';

/** Node order of the Tywin repair workflow (src/external.ts, workflow v2). v1 runs omit some nodes. */
export const WORKFLOW_NODES = ['input', 'detect', 'investigate', 'repair', 'enforce', 'review', 'validate'] as const;

export function orderCheckpoints(checkpoints: readonly CheckpointView[]): CheckpointView[] {
  return [...checkpoints].sort((a, b) => a.checkpoint.createdAt.localeCompare(b.checkpoint.createdAt) || a.checkpoint.superstep - b.checkpoint.superstep);
}

/** Nodes completed at or before `index`, accumulated across the ordered checkpoint history. */
export function completedThrough(ordered: readonly CheckpointView[], index: number): Set<string> {
  const done = new Set<string>();
  for (const view of ordered.slice(0, index + 1)) for (const node of view.checkpoint.completedNodeIds) done.add(node);
  return done;
}

const PHASE_TONE = { after_superstep: 'muted', waiting: 'info', failed: 'bad', finished: 'ok' } as const;

export function NodeProgress({ ordered, index }: { ordered: readonly CheckpointView[]; index: number }) {
  const done = completedThrough(ordered, index);
  const next = new Set(ordered[index]?.checkpoint.nextNodeIds ?? []);
  const present = new Set(ordered.flatMap((view) => [...view.checkpoint.completedNodeIds, ...view.checkpoint.nextNodeIds]));
  const nodes = WORKFLOW_NODES.filter((node) => present.has(node) || done.has(node));
  const extra = [...present].filter((node) => !(WORKFLOW_NODES as readonly string[]).includes(node));
  const failed = ordered[index]?.checkpoint.phase === 'failed';
  return (
    <ol className="flex flex-wrap items-center gap-1.5" aria-label="Workflow node progress at the selected checkpoint">
      {[...nodes, ...extra].map((node, position) => {
        const state = done.has(node) ? 'done' : next.has(node) ? (failed ? 'failed' : 'next') : 'pending';
        return (
          <li key={node} className="flex items-center gap-1.5">
            {position > 0 && <span className={cx('h-px w-4', state === 'pending' ? 'bg-line' : 'bg-line-strong')} aria-hidden />}
            <span className={cx('rounded border px-2 py-1 font-mono text-[11.5px]',
              state === 'done' && 'border-ok/30 bg-ok-soft text-ok',
              state === 'next' && 'border-gold-line bg-gold-soft text-gold',
              state === 'failed' && 'border-bad/30 bg-bad-soft text-bad',
              state === 'pending' && 'border-line text-ink-4')}
              title={state === 'done' ? 'Completed' : state === 'next' ? 'Scheduled next' : state === 'failed' ? 'Failed here' : 'Not reached'}>
              {node}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

type Marker = { kind: 'interrupted' | 'resuming' | 'recovered' | 'indeterminate'; at: string; text: string; key: string };

function markerFor(event: ExecutionEvent, index: number): Marker | null {
  const text = describe(event).text;
  const key = `${event.timestamp}-${index}`;
  if (event.kind === 'job.interrupted') return { kind: 'interrupted', at: event.timestamp, text, key };
  if (event.kind === 'run.resuming') return { kind: 'resuming', at: event.timestamp, text, key };
  if (event.kind === 'job.recovered' || event.kind === 'shift.recovered') return { kind: 'recovered', at: event.timestamp, text, key };
  if (isIndeterminate(event)) return { kind: 'indeterminate', at: event.timestamp, text, key };
  return null;
}

const MARKER_STYLE: Record<Marker['kind'], { icon: ReactNode; className: string }> = {
  interrupted: { icon: <Zap className="size-3" />, className: 'border-bad/30 bg-bad-soft text-bad' },
  indeterminate: { icon: <Zap className="size-3" />, className: 'border-gold-line bg-gold-soft text-gold' },
  resuming: { icon: <RotateCcw className="size-3" />, className: 'border-gold-line bg-gold-soft text-gold' },
  recovered: { icon: <RotateCcw className="size-3" />, className: 'border-gold-line bg-gold-soft text-gold' },
};

/**
 * Checkpoint history in the visual language of Kokonut AI Stack Trace: a framed card, one row per
 * committed checkpoint with a connector, run boundaries, and the recorded interruption and resume
 * events placed by timestamp. Only persisted checkpoints and recovery events are drawn.
 */
export function CheckpointTimeline({ checkpoints, selected, onSelect, recovery = [] }: {
  checkpoints: readonly CheckpointView[]; selected: number; onSelect: (index: number) => void; recovery?: readonly ExecutionEvent[];
}) {
  const ordered = orderCheckpoints(checkpoints);
  if (ordered.length === 0) {
    return <EmptyState icon={<Flag className="size-5" />} title="No checkpoints">This job has no run yet, or its run has not committed a checkpoint.</EmptyState>;
  }
  const runs = [...new Set(ordered.map((view) => view.workflowRunId))];
  const markers = recovery.map((event, index) => markerFor(event, index)).filter((marker): marker is Marker => marker !== null).sort((a, b) => a.at.localeCompare(b.at));
  const markersBefore = (index: number) => markers.filter((marker) => marker.at <= ordered[index]!.checkpoint.createdAt && (index === 0 || marker.at > ordered[index - 1]!.checkpoint.createdAt));
  const trailing = markers.filter((marker) => marker.at > ordered.at(-1)!.checkpoint.createdAt);
  const markerRow = (marker: Marker) => (
    <li key={marker.key} className="relative grid grid-cols-[20px_1fr_auto] items-center gap-3 px-3.5 py-1.5">
      <span className="relative flex h-full items-center justify-center" aria-hidden><span className="absolute inset-y-[-6px] w-px border-l border-dashed border-white/[0.12]" /></span>
      <span className={cx('inline-flex w-fit items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px]', MARKER_STYLE[marker.kind].className)}>
        {MARKER_STYLE[marker.kind].icon}{marker.text}
      </span>
      <time className="tabular text-2xs text-ink-4" dateTime={marker.at}>{dateTime(marker.at)}</time>
    </li>
  );
  return (
    <div className="rounded-[18px] bg-white/[0.025] p-1 ring-1 ring-white/[0.04]">
      <ol className="overflow-hidden rounded-[14px] bg-zinc-900 py-1.5 ring-1 ring-white/[0.07]">
        {ordered.map((view, index) => {
          const runIndex = runs.indexOf(view.workflowRunId);
          const startsRun = index === 0 || ordered[index - 1]!.workflowRunId !== view.workflowRunId;
          const active = index === selected;
          const phase = view.checkpoint.phase;
          return (
            <Fragment key={`${view.workflowRunId}:${view.checkpoint.id}`}>
              {markersBefore(index).map(markerRow)}
              {startsRun && (
                <li className="flex items-center gap-2 px-3.5 pt-3 pb-1.5">
                  {runIndex === 0 ? <GitBranch className="size-3.5 text-ink-4" /> : <RotateCcw className="size-3.5 text-gold" />}
                  <Label>{runIndex === 0 ? 'Original workflow run' : `Resumed workflow run ${runIndex}`}</Label>
                  <Mono className="text-2xs text-ink-4" title={view.workflowRunId}>{shortId(view.workflowRunId)}</Mono>
                </li>
              )}
              <li>
                <button type="button" onClick={() => onSelect(index)} aria-current={active || undefined}
                  className={cx('relative grid w-full grid-cols-[20px_1fr_auto] items-center gap-3 rounded-lg px-3.5 py-2 text-left transition-colors',
                    active ? 'bg-white/[0.05]' : 'hover:bg-white/[0.03]')}>
                  <span className="relative flex h-full items-center justify-center" aria-hidden>
                    <span className={cx('absolute w-px bg-white/[0.08]', index === 0 ? 'top-1/2 bottom-[-8px]' : index === ordered.length - 1 ? 'top-[-8px] bottom-1/2' : 'inset-y-[-8px]')} />
                    <motion.span layout className={cx('relative size-2 rounded-full ring-[3px] ring-zinc-900',
                      active ? 'bg-gold shadow-[0_0_0_3px_rgb(213_188_134/0.18)]' : phase === 'failed' ? 'bg-bad' : phase === 'finished' ? 'bg-ok' : 'bg-ink-4')} />
                  </span>
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className={cx('font-mono text-[12.5px]', active ? 'text-ink' : 'text-ink-2')}>Superstep {view.checkpoint.superstep}</span>
                      <Badge tone={PHASE_TONE[phase]}>{humanize(phase)}</Badge>
                      {view.terminal && <Badge tone={view.terminal.status === 'succeeded' ? 'ok' : 'bad'}>{humanize(view.terminal.outcome)}</Badge>}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-2xs text-ink-4">
                      {view.checkpoint.completedNodeIds.join(', ') || '—'}
                      {view.checkpoint.nextNodeIds.length > 0 && <span> → {view.checkpoint.nextNodeIds.join(', ')}</span>}
                    </span>
                  </span>
                  <time className="tabular text-2xs text-ink-4" dateTime={view.checkpoint.createdAt}>{timeOnly(view.checkpoint.createdAt)}</time>
                </button>
              </li>
            </Fragment>
          );
        })}
        {trailing.map(markerRow)}
      </ol>
    </div>
  );
}

const timeOnly = (value: string) => new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
