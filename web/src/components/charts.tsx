import type { ExecutionEvent } from '../api/types.ts';
import { eventBuckets, ROLE_LABELS, specialistAttempts } from '../lib/events.ts';
import { duration } from '../lib/format.ts';
import { motion } from 'motion/react';
import { EASE, cx } from './ui.tsx';

/** Stacked bar of persisted shift time accounting. */
export function TimingBar({ executionMs, idleMs, downtimeMs }: { executionMs: number; idleMs: number; downtimeMs: number }) {
  const total = executionMs + idleMs + downtimeMs;
  const parts = [
    { label: 'Execution', value: executionMs, color: 'bg-gold' },
    { label: 'Monitoring', value: idleMs, color: 'bg-ink-4' },
    { label: 'Downtime', value: downtimeMs, color: 'bg-bad/70' },
  ];
  return (
    <div>
      <div className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
        {total > 0 && parts.map((part) => part.value > 0 && (
          <motion.div key={part.label} className={part.color} initial={false} animate={{ width: `${(part.value / total) * 100}%` }} transition={{ duration: 0.6, ease: EASE }} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-2xs">
        {parts.map((part) => (
          <span key={part.label} className="flex items-center gap-1.5 text-ink-3">
            <span className={cx('size-1.5 rounded-full', part.color)} aria-hidden />
            {part.label} <span className="tabular text-ink-2">{duration(part.value)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Events per minute over the last `minutes`, from persisted stream events only. */
export function ActivityHistogram({ events, minutes = 30, now = Date.now() }: { events: readonly ExecutionEvent[]; minutes?: number; now?: number }) {
  const buckets = eventBuckets(events, 60_000, minutes, now);
  const max = Math.max(1, ...buckets);
  const total = buckets.reduce((sum, value) => sum + value, 0);
  return (
    <div>
      <div className="flex h-10 items-end gap-[3px]" role="img" aria-label={`${total} events in the last ${minutes} minutes`}>
        {buckets.map((value, index) => (
          <div key={index} className={cx('flex-1 rounded-[1px]', value ? 'bg-gold/70' : 'bg-line')}
            style={{ height: value ? `${Math.max(12, (value / max) * 100)}%` : '2px' }} title={`${value} event(s)`} />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-2xs text-ink-4">
        <span>{minutes}m ago</span>
        <span>now</span>
      </div>
    </div>
  );
}

const ROLES = ['investigator', 'repair_engineer', 'reviewer'] as const;

/** Specialist attempt lanes reconstructed from agent.attempt.started/finished events. */
export function SpecialistTimeline({ events, now = Date.now() }: { events: readonly ExecutionEvent[]; now?: number }) {
  const attempts = specialistAttempts(events);
  if (attempts.length === 0) {
    return <p className="px-5 py-6 text-xs text-ink-3">No specialist attempts in this stream yet. Lanes appear when Tirion specialists start.</p>;
  }
  const start = Math.min(...attempts.map((attempt) => attempt.startedAt));
  const end = Math.max(...attempts.map((attempt) => attempt.finishedAt ?? now));
  const span = Math.max(1_000, end - start);
  return (
    <div className="space-y-3 px-5 py-4">
      {ROLES.map((role) => {
        const lane = attempts.filter((attempt) => attempt.role === role);
        return (
          <div key={role} className="grid grid-cols-[120px_1fr] items-center gap-3">
            <div className="text-xs text-ink-2">{ROLE_LABELS[role]}</div>
            <div className="relative h-5 rounded bg-canvas ring-1 ring-line ring-inset">
              {lane.map((attempt, index) => {
                const left = ((attempt.startedAt - start) / span) * 100;
                const width = Math.max(1.2, (((attempt.finishedAt ?? now) - attempt.startedAt) / span) * 100);
                const running = attempt.finishedAt === null;
                const color = running ? 'bg-gold/40 ring-1 ring-gold-line' : attempt.status === 'succeeded' ? 'bg-ok/60' : 'bg-bad/60';
                return (
                  <div key={index} className={cx('absolute inset-y-1 rounded-sm', color, running && 'animate-live')}
                    style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }}
                    title={`Attempt ${attempt.attempt}${attempt.jobId != null ? ` · job ${attempt.jobId}` : ''} · ${running ? 'running' : attempt.status ?? 'finished'} · ${duration((attempt.finishedAt ?? now) - attempt.startedAt)}`} />
                );
              })}
            </div>
          </div>
        );
      })}
      <div className="grid grid-cols-[120px_1fr] gap-3 text-2xs text-ink-4">
        <span />
        <div className="flex justify-between"><span>{new Date(start).toLocaleTimeString('en-US', { hour12: false })}</span><span>{duration(span)}</span></div>
      </div>
    </div>
  );
}
