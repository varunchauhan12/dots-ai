import { Tooltip } from '@base-ui/react/tooltip';
import { AlertTriangle, ChevronRight, Info, KeyRound, Loader2, PlugZap, RefreshCw, ServerOff } from 'lucide-react';
import { AnimatePresence, animate, motion, useReducedMotion } from 'motion/react';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes } from 'react';
import { ApiError } from '../api/client.ts';
import type { JobStatus } from '../api/types.ts';
import { explain } from '../lib/messages.ts';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');
export const EASE = [0.23, 1, 0.32, 1] as const;

/* ---------------------------------------------------------------------------------------------
 * Surfaces
 * ------------------------------------------------------------------------------------------- */

export function Panel({ children, className, as: Tag = 'section', ...rest }: {
  children: ReactNode; className?: string; as?: 'section' | 'div' | 'article'; 'aria-label'?: string; 'aria-labelledby'?: string; id?: string;
}) {
  return (
    <Tag className={cx('rounded-xl border border-white/[0.06] bg-surface shadow-[0_1px_0_rgba(255,255,255,0.03)_inset,0_8px_24px_-12px_rgba(0,0,0,0.5)]', className)}
      data-print-surface {...rest}>
      {children}
    </Tag>
  );
}

/** Compact section header. `subtitle` is shown as a muted inline hint, `info` as a tooltip. */
export function PanelHeader({ title, subtitle, actions, id, info }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; id?: string; info?: ReactNode }) {
  return (
    <header className="flex min-h-11 items-center justify-between gap-3 px-4 pt-3 pb-2">
      <div className="flex min-w-0 items-center gap-2">
        <h2 id={id} className="flex items-center gap-1.5 text-[13px] font-medium tracking-tight text-ink">{title}</h2>
        {info && <InfoTip>{info}</InfoTip>}
        {subtitle && <span className="truncate text-xs text-ink-3">{subtitle}</span>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}

export function PageHeader({ title, description, actions, eyebrow }: { title: string; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <div className="mb-1.5 text-2xs font-medium uppercase tracking-[0.12em] text-ink-4">{eyebrow}</div>}
        <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">{title}</h1>
        {description && <div className="mt-1 max-w-2xl text-[13px] text-ink-3">{description}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
 * Controls
 * ------------------------------------------------------------------------------------------- */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
const BUTTON: Record<ButtonVariant, string> = {
  primary: 'bg-gold text-[#14130f] hover:bg-gold-bright border-transparent font-medium shadow-[0_1px_0_rgba(255,255,255,0.25)_inset,0_6px_16px_-8px_rgba(213,188,134,0.6)]',
  secondary: 'bg-raised text-ink border-white/[0.07] hover:border-white/[0.12] hover:bg-hover',
  ghost: 'bg-transparent text-ink-2 border-transparent hover:bg-hover hover:text-ink',
  danger: 'bg-transparent text-bad border-bad/25 hover:border-bad/45 hover:bg-bad-soft',
};

export function Button({ variant = 'secondary', size = 'md', busy, icon, children, className, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: 'sm' | 'md' | 'lg'; busy?: boolean; icon?: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg border transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : size === 'lg' ? 'h-9 px-4 text-[13px]' : 'h-8 px-3 text-[13px]',
        BUTTON[variant],
        className,
      )}
      {...rest}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

/** Inline segmented control (filters, modes). */
export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: ReactNode; count?: number }[]; onChange: (value: T) => void; label: string;
}) {
  const id = useId();
  return (
    <div role="group" aria-label={label} className="relative inline-flex rounded-lg border border-white/[0.06] bg-canvas p-0.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button key={option.value} type="button" aria-pressed={active} onClick={() => onChange(option.value)}
            className={cx('relative h-7 rounded-md px-2.5 text-xs transition-colors', active ? 'text-ink' : 'text-ink-3 hover:text-ink-2')}>
            {active && <motion.span layoutId={`${id}-seg`} className="absolute inset-0 rounded-md bg-raised shadow-[0_1px_0_rgba(255,255,255,0.05)_inset]" transition={{ duration: 0.25, ease: EASE }} />}
            <span className="relative flex items-center gap-1.5">{option.label}{option.count !== undefined && <span className="tabular text-ink-4">{option.count}</span>}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
 * Status
 * ------------------------------------------------------------------------------------------- */

type Tone = 'neutral' | 'gold' | 'ok' | 'bad' | 'info' | 'muted';
const BADGE: Record<Tone, string> = {
  neutral: 'border-white/[0.1] text-ink-2',
  gold: 'border-gold-line bg-gold-soft text-gold',
  ok: 'border-ok/25 bg-ok-soft text-ok',
  bad: 'border-bad/25 bg-bad-soft text-bad',
  info: 'border-info/25 bg-info-soft text-info',
  muted: 'border-white/[0.07] text-ink-3',
};

export function Badge({ tone = 'neutral', children, dot, className, title }: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string; title?: string }) {
  return (
    <span title={title} className={cx('inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-md border px-1.5 text-2xs font-medium', BADGE[tone], className)}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}

export const JOB_STATUS_TONE: Record<JobStatus, Tone> = {
  queued: 'muted', running: 'info', healthy: 'ok', repaired: 'gold', rejected: 'bad', failed: 'bad', interrupted: 'bad', needs_human_review: 'gold',
};
export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Queued', running: 'Executing', healthy: 'Healthy', repaired: 'Validated', rejected: 'Rejected', failed: 'Failed',
  interrupted: 'Interrupted', needs_human_review: 'Needs review',
};

export function JobStatusBadge({ status }: { status: JobStatus }) {
  return (
    <Badge tone={JOB_STATUS_TONE[status]} dot className={status === 'running' ? '[&>span:first-child]:animate-live' : undefined}>
      {JOB_STATUS_LABEL[status]}
    </Badge>
  );
}

export function LiveDot({ tone = 'ok', pulse = true }: { tone?: 'ok' | 'gold' | 'bad' | 'muted'; pulse?: boolean }) {
  const color = { ok: 'bg-ok', gold: 'bg-gold', bad: 'bg-bad', muted: 'bg-ink-4' }[tone];
  return (
    <span className="relative inline-flex size-1.5" aria-hidden>
      {pulse && <span className={cx('absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping', color)} />}
      <span className={cx('relative inline-block size-1.5 rounded-full', color)} />
    </span>
  );
}

export function Mono({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return <span title={title} className={cx('font-mono text-[12px] tracking-tight', className)}>{children}</span>;
}

export function Label({ children }: { children: ReactNode }) {
  return <div className="text-2xs font-medium uppercase tracking-[0.1em] text-ink-4">{children}</div>;
}

/** Animates numeric changes; renders non-numbers as-is. */
export function AnimatedNumber({ value, className }: { value: ReactNode; className?: string }) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef<number | null>(null);
  useEffect(() => {
    if (typeof value !== 'number' || !ref.current) return;
    const from = previous.current ?? value;
    previous.current = value;
    if (reduced || from === value) { ref.current.textContent = String(value); return; }
    const controls = animate(from, value, { duration: 0.6, ease: EASE, onUpdate: (latest) => { if (ref.current) ref.current.textContent = String(Math.round(latest)); } });
    return () => controls.stop();
  }, [value, reduced]);
  return <span ref={ref} className={cx('tabular', className)}>{value}</span>;
}

export function Stat({ label, value, hint, accent, icon }: { label: string; value: ReactNode; hint?: ReactNode; accent?: boolean; icon?: ReactNode }) {
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-center gap-1.5 text-ink-4">{icon}<Label>{label}</Label></div>
      <div className={cx('mt-2 text-[26px] font-semibold leading-none tracking-[-0.03em]', accent ? 'text-gold' : 'text-ink')}><AnimatedNumber value={value} /></div>
      {hint && <div className="mt-1.5 truncate text-xs text-ink-3">{hint}</div>}
    </div>
  );
}

export function Meter({ value, max, tone = 'gold', label }: { value: number; max: number; tone?: 'gold' | 'ok' | 'bad' | 'info'; label?: string }) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const color = { gold: 'bg-gold', ok: 'bg-ok', bad: 'bg-bad', info: 'bg-info' }[tone];
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]" role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label}>
      <motion.div className={cx('h-full rounded-full', color)} initial={false} animate={{ width: `${ratio * 100}%` }} transition={{ duration: 0.6, ease: EASE }} />
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
 * Disclosure, tooltips
 * ------------------------------------------------------------------------------------------- */

export function Tip({ content, children, trigger }: { content: ReactNode; children?: ReactNode; trigger?: ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={trigger ?? <span className="inline-flex" />}>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6}>
          <Tooltip.Popup className="z-[70] max-w-xs rounded-md border border-white/[0.08] bg-raised px-2.5 py-1.5 text-xs leading-relaxed text-ink-2 shadow-xl transition-[opacity,transform] duration-150 data-[ending-style]:opacity-0 data-[starting-style]:-translate-y-0.5 data-[starting-style]:opacity-0">
            {content}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function InfoTip({ children, label = 'More information' }: { children: ReactNode; label?: string }) {
  return (
    <Tip content={children} trigger={<button type="button" aria-label={label} className="inline-flex text-ink-4 transition-colors hover:text-ink-2" />}>
      <Info aria-hidden className="size-3.5" />
    </Tip>
  );
}

/** Animated expandable section. Content stays mounted only while open. */
export function Disclosure({ summary, children, defaultOpen = false, className, meta }: {
  summary: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string; meta?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={className}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="group flex w-full items-center gap-2 py-1 text-left text-xs text-ink-2 transition-colors hover:text-ink">
        <ChevronRight className={cx('size-3.5 text-ink-4 transition-transform duration-200', open && 'rotate-90')} aria-hidden />
        <span className="min-w-0 flex-1">{summary}</span>
        {meta}
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div id={id} initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden">
            <div className="pt-2 pb-1">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
 * Loading, empty and error states
 * ------------------------------------------------------------------------------------------- */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded bg-white/[0.05]', className)} aria-hidden />;
}

export function LoadingBlock({ label = 'Loading', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="space-y-2.5 p-4" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className={cx('h-3.5', index % 2 ? 'w-2/3' : 'w-full')} />)}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-9 text-center">
      {icon && <div className="mb-3 grid size-9 place-items-center rounded-lg border border-white/[0.06] bg-raised text-ink-4">{icon}</div>}
      <p className="text-[13px] font-medium text-ink-2">{title}</p>
      {children && <div className="mt-1 max-w-sm text-xs leading-relaxed text-ink-3">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Failure state that distinguishes disconnected, unauthorized and request-specific errors. */
export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const kind = error instanceof ApiError ? error.kind : 'server';
  const icon = kind === 'unauthorized' ? <KeyRound className="size-4" /> : kind === 'proxy_offline' ? <PlugZap className="size-4" />
    : kind === 'backend_offline' ? <ServerOff className="size-4" /> : <AlertTriangle className="size-4" />;
  const title = kind === 'unauthorized' ? 'Not authorized' : kind === 'proxy_offline' ? 'Console server disconnected'
    : kind === 'backend_offline' ? 'Tywin API disconnected' : 'Request failed';
  return (
    <div className={cx('flex items-start gap-3', compact ? 'px-4 py-3.5' : 'px-5 py-8')} role="alert">
      <div className={cx('grid size-7 shrink-0 place-items-center rounded-md', kind === 'unauthorized' ? 'bg-gold-soft text-gold' : 'bg-bad-soft text-bad')}>{icon}</div>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-3">{explain(error)}</p>
      </div>
      {onRetry && <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={onRetry}>Retry</Button>}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
 * Forms
 * ------------------------------------------------------------------------------------------- */

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor: string }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-ink-2">{label}</label>
      {children}
      {error ? <p className="mt-1.5 text-xs text-bad" role="alert">{error}</p> : hint ? <p className="mt-1.5 text-2xs text-ink-4">{hint}</p> : null}
    </div>
  );
}

const inputClass = 'h-8 w-full rounded-lg border bg-canvas px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-colors focus:outline-none';

export function Input({ invalid, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input aria-invalid={invalid || undefined} className={cx(inputClass, invalid ? 'border-bad/60' : 'border-white/[0.08] focus:border-gold-line', className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(/(?:^|\s)w-/.test(className ?? '') ? inputClass.replace('w-full ', '') : inputClass, 'appearance-none border-white/[0.08] bg-[length:10px] bg-[right_0.6rem_center] bg-no-repeat pr-7 focus:border-gold-line', className)}
      style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%23858B95' fill='none' stroke-width='1.4'/%3E%3C/svg%3E\")" }}
      {...rest}>
      {children}
    </select>
  );
}

export function KeyValue({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(104px,auto)_1fr] gap-x-5 gap-y-2 text-xs">
      {items.map(([key, value], index) => (
        <div key={index} className="contents">
          <dt className="text-ink-4">{key}</dt>
          <dd className="min-w-0 break-words text-ink-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
