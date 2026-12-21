import { RotateCcw, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { ExecutionEvent } from '../api/types.ts';
import { clean, describe } from '../lib/events.ts';
import { dateTime, shortId } from '../lib/format.ts';
import { EmptyState, LoadingBlock, Mono, cx } from './ui.tsx';

/**
 * Persisted recovery evidence (GET …/recovery). Only renders what the API recorded;
 * an empty list means no interruption was recorded, and the UI says exactly that.
 */
export function RecoveryList({ events, compact, scope = 'run' }: { events: readonly ExecutionEvent[] | undefined; compact?: boolean; scope?: 'run' | 'shift' }) {
  if (events === undefined) return <LoadingBlock rows={2} label="Loading recovery history" />;
  if (events.length === 0) {
    return (
      <EmptyState icon={<ShieldCheck className="size-5" />} title="No interruptions recorded">
        The durable event log contains no interruption, recovery or resume records for this {scope}.
      </EmptyState>
    );
  }
  return (
    <ol className="divide-y divide-line">
      {events.map((event, index) => {
        const interruption = event.kind === 'job.interrupted' || event.kind === 'job.settled';
        const { text } = describe(event);
        return (
          <li key={`${event.timestamp}-${index}`} className={cx('flex items-start gap-3', compact ? 'px-3 py-2.5' : 'px-5 py-3')}>
            <span className={cx('mt-0.5', interruption ? 'text-bad' : 'text-gold')}>
              {interruption ? <TriangleAlert className="size-3.5" /> : <RotateCcw className="size-3.5" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] text-ink">{text}</div>
              <div className="mt-0.5 flex flex-wrap gap-x-3 text-2xs text-ink-3">
                <Mono className="text-2xs">{clean(event.kind)}</Mono>
                {event.repository && <span>{clean(event.repository)}{event.prNumber != null ? `#${event.prNumber}` : ''}</span>}
                {event.runId && <Mono className="text-2xs">{shortId(event.runId)}</Mono>}
              </div>
            </div>
            <time className="tabular shrink-0 text-2xs text-ink-3" dateTime={event.timestamp}>{dateTime(event.timestamp)}</time>
          </li>
        );
      })}
    </ol>
  );
}
