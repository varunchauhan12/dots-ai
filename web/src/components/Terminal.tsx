/**
 * Live, read-only view of persisted execution events, built on Cult UI's Terminal Animation window
 * primitives. There is no command channel and no typing effect: events already in the log when the
 * view opened are shown as recorded history; only events that arrive afterwards over SSE animate in.
 * Every untrusted value passes through clean() (via toLogLine) and is rendered as text.
 */
import { ArrowDownToLine, Check, Copy, Pause } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ExecutionEvent } from '../api/types.ts';
import { CATEGORY_LABELS, plainLine, toLogLine, type EventCategory, type Tone } from '../lib/events.ts';
import { cx, EASE } from './ui.tsx';
import { TerminalAnimationBlinkingCursor, TerminalAnimationContent, TerminalAnimationWindow } from './vendor/terminal-animation.tsx';

const TONE: Record<Tone, string> = {
  neutral: 'text-ink', muted: 'text-ink-3', accent: 'text-gold', success: 'text-ok', danger: 'text-bad', info: 'text-info',
};
const CATEGORY_TONE: Partial<Record<EventCategory, string>> = { specialist: 'text-info/80', recovery: 'text-gold', checkpoint: 'text-ink-3', result: 'text-ok/80' };
const RENDER_LIMIT = 2_000;
const HISTORY_SKEW_MS = 2_000;

export function EventTerminal({ events, source, className, emptyMessage = 'Waiting for events…', live = false, title }: {
  events: readonly ExecutionEvent[];
  /** Stream identity, used for the accessible name and the copied header. */
  source: string;
  className?: string;
  emptyMessage?: string;
  /** The stream is connected; shows the cursor after the last line. */
  live?: boolean;
  title?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  // Events recorded before this view opened are history, however the SSE replay batches them; only events
  // recorded after it opened animate in. A small allowance covers an event written while the page loads.
  const openedAt = useRef(Date.now());
  const isHistory = (event: ExecutionEvent) => Date.parse(event.timestamp) < openedAt.current - HISTORY_SKEW_MS;
  const history = useMemo(() => { let count = 0; for (const event of events) if (isHistory(event)) count++; return count; }, [events]);
  const start = Math.max(0, events.length - RENDER_LIMIT);
  const lines = useMemo(() => events.slice(start).map((event, index) => ({ line: toLogLine(event), index: start + index, recorded: isHistory(event) })), [events, start]);

  useLayoutEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [lines, follow]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onScroll = () => {
      const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      setFollow((current) => (current === atBottom ? current : atBottom));
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, []);

  const copy = () => {
    const text = [`# ${source}`, ...events.map(plainLine)].join('\n');
    void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1_400); });
  };

  return (
    <TerminalAnimationWindow animateOnVisible={false} minHeight="0" backgroundColor="#0d0f12"
      className={cx('rounded-xl border border-white/[0.06]', className)}>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-white/[0.05] px-3">
        <span className="flex gap-1.5" aria-hidden><span className="size-2.5 rounded-full bg-white/[0.08]" /><span className="size-2.5 rounded-full bg-white/[0.08]" /><span className="size-2.5 rounded-full bg-white/[0.08]" /></span>
        <span className="ml-1 truncate font-mono text-2xs text-ink-4">{title ?? source}</span>
        <span className="ml-auto flex items-center gap-0.5">
          <button type="button" onClick={() => setFollow(!follow)} aria-pressed={follow} aria-label={follow ? 'Pause auto-scroll' : 'Follow new events'}
            className="grid size-6 place-items-center rounded text-ink-4 transition-colors hover:bg-white/[0.05] hover:text-ink-2">
            {follow ? <Pause className="size-3" /> : <ArrowDownToLine className="size-3" />}
          </button>
          <button type="button" onClick={copy} aria-label="Copy log" className="grid size-6 place-items-center rounded text-ink-4 transition-colors hover:bg-white/[0.05] hover:text-ink-2">
            {copied ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
          </button>
        </span>
      </div>
      <TerminalAnimationContent className="min-h-0 flex-1 p-0 sm:p-0">
        <div ref={scroller} role="log" aria-label={`Execution events: ${source}`} aria-live="off" data-testid="event-terminal"
          className="h-full overflow-y-auto px-3 py-2.5 font-mono text-[11.5px] leading-[1.65]">
          {events.length === 0 && <div className="text-ink-4">{emptyMessage}</div>}
          {start > 0 && <div className="pb-1 text-ink-4">… {start} earlier event{start === 1 ? '' : 's'} not shown (copy includes all)</div>}
          {history > 0 && events.length > 0 && <div className="pb-1 text-2xs uppercase tracking-[0.12em] text-ink-4">Recorded history · {history} event{history === 1 ? '' : 's'}</div>}
          <AnimatePresence initial={false}>
            {lines.map(({ line, index, recorded }, position) => {
              const fresh = !recorded;
              const boundary = fresh && history > 0 && (position === 0 ? index > 0 : lines[position - 1]!.recorded);
              return (
                <motion.div key={index} initial={fresh ? { opacity: 0, x: -4 } : false} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25, ease: EASE }}
                  className={cx('flex gap-3 whitespace-pre-wrap break-words', boundary && 'mt-1 border-t border-gold-line/40 pt-1')}
                  data-history={fresh ? undefined : ''}>
                  <span className="shrink-0 text-ink-4">{line.time}</span>
                  <span className={cx('w-[74px] shrink-0 text-2xs uppercase leading-[19px] tracking-wider', CATEGORY_TONE[line.category] ?? 'text-ink-4')}>{CATEGORY_LABELS[line.category]}</span>
                  <span className={cx('min-w-0', TONE[line.tone])}>{line.text}{line.context ? <span className="text-ink-4">{'  '}{line.context}</span> : null}</span>
                </motion.div>
              );
            })}
          </AnimatePresence>
          {live && <div className="pt-0.5 text-ink-4"><span className="text-gold/70">›</span><TerminalAnimationBlinkingCursor className="h-[13px] w-[6px] translate-y-[2px] bg-gold/50" /></div>}
        </div>
      </TerminalAnimationContent>
    </TerminalAnimationWindow>
  );
}
