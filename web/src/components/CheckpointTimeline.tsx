import { Flag, GitBranch } from 'lucide-react';
import type { CheckpointView } from '../api/types.ts';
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

export function CheckpointTimeline({ checkpoints, selected, onSelect }: {
  checkpoints: readonly CheckpointView[]; selected: number; onSelect: (index: number) => void;
}) {
  const ordered = orderCheckpoints(checkpoints);
  if (ordered.length === 0) {
    return <EmptyState icon={<Flag className="size-5" />} title="No checkpoints">This job has no run yet, or its run has not committed a checkpoint.</EmptyState>;
  }
  const runs = [...new Set(ordered.map((view) => view.workflowRunId))];
  return (
    <ol className="py-2">
      {ordered.map((view, index) => {
        const runIndex = runs.indexOf(view.workflowRunId);
        const startsRun = index === 0 || ordered[index - 1]!.workflowRunId !== view.workflowRunId;
        const active = index === selected;
        return (
          <li key={`${view.workflowRunId}:${view.checkpoint.id}`}>
            {startsRun && (
              <div className="flex items-center gap-2 px-5 pt-3 pb-1.5">
                <GitBranch className="size-3.5 text-ink-4" />
                <Label>{runIndex === 0 ? 'Original workflow run' : `Resumed workflow run ${runIndex}`}</Label>
                <Mono className="text-2xs text-ink-4" title={view.workflowRunId}>{shortId(view.workflowRunId)}</Mono>
              </div>
            )}
            <button type="button" onClick={() => onSelect(index)} aria-current={active || undefined}
              className={cx('relative grid w-full grid-cols-[20px_1fr_auto] items-center gap-3 px-5 py-2 text-left transition-colors',
                active ? 'bg-raised' : 'hover:bg-raised/60')}>
              <span className="relative flex h-full justify-center" aria-hidden>
                <span className="absolute inset-y-[-8px] w-px bg-line" />
                <span className={cx('relative mt-0.5 size-2 rounded-full ring-2 ring-surface',
                  active ? 'bg-gold' : view.checkpoint.phase === 'failed' ? 'bg-bad' : view.checkpoint.phase === 'finished' ? 'bg-ok' : 'bg-line-strong')} />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  <span className="text-[13px] text-ink">Superstep {view.checkpoint.superstep}</span>
                  <Badge tone={PHASE_TONE[view.checkpoint.phase]}>{humanize(view.checkpoint.phase)}</Badge>
                  {view.terminal && <Badge tone={view.terminal.status === 'succeeded' ? 'ok' : 'bad'}>{humanize(view.terminal.outcome)}</Badge>}
                </span>
                <span className="mt-0.5 block truncate font-mono text-2xs text-ink-3">
                  {view.checkpoint.completedNodeIds.join(', ') || '—'}
                  {view.checkpoint.nextNodeIds.length > 0 && <span className="text-ink-4"> → {view.checkpoint.nextNodeIds.join(', ')}</span>}
                </span>
              </span>
              <time className="tabular text-2xs text-ink-3" dateTime={view.checkpoint.createdAt}>{dateTime(view.checkpoint.createdAt)}</time>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
