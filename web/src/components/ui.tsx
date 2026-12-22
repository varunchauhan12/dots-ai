import { AlertTriangle, KeyRound, Loader2, PlugZap, RefreshCw, ServerOff } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { ApiError } from '../api/client.ts';
import type { JobStatus } from '../api/types.ts';
import { explain } from '../lib/messages.ts';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

export function Panel({ children, className, as: Tag = 'section', ...rest }: {
  children: ReactNode; className?: string; as?: 'section' | 'div' | 'article'; 'aria-label'?: string; 'aria-labelledby'?: string; id?: string;
}) {
  return <Tag className={cx('rounded-lg border border-line bg-surface', className)} {...rest}>{children}</Tag>;
}

export function PanelHeader({ title, subtitle, actions, id }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; id?: string }) {
  return (
    <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-3.5">
      <div className="min-w-0">
        <h2 id={id} className="text-[13px] font-medium tracking-tight text-ink">{title}</h2>
        {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-ink-3">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
const BUTTON: Record<ButtonVariant, string> = {
  primary: 'bg-gold text-canvas hover:bg-gold-bright border-transparent font-medium',
  secondary: 'bg-raised text-ink border-line hover:border-line-strong hover:bg-hover',
  ghost: 'bg-transparent text-ink-2 border-transparent hover:bg-hover hover:text-ink',
  danger: 'bg-transparent text-bad border-line hover:border-bad/50 hover:bg-bad-soft',
};

export function Button({ variant = 'secondary', size = 'md', busy, icon, children, className, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: 'sm' | 'md'; busy?: boolean; icon?: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md border transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-[13px]',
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

type Tone = 'neutral' | 'gold' | 'ok' | 'bad' | 'info' | 'muted';
const BADGE: Record<Tone, string> = {
  neutral: 'border-line-strong text-ink-2',
  gold: 'border-gold-line bg-gold-soft text-gold',
  ok: 'border-ok/25 bg-ok-soft text-ok',
  bad: 'border-bad/25 bg-bad-soft text-bad',
  info: 'border-info/25 bg-info-soft text-info',
  muted: 'border-line text-ink-3',
};

export function Badge({ tone = 'neutral', children, dot, className, title }: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string; title?: string }) {
  return (
    <span title={title} className={cx('inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded border px-1.5 text-2xs font-medium', BADGE[tone], className)}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}

export const JOB_STATUS_TONE: Record<JobStatus, Tone> = {
  queued: 'muted', running: 'info', healthy: 'ok', repaired: 'gold', rejected: 'bad', failed: 'bad', interrupted: 'bad', needs_human_review: 'gold',
};
export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Queued', running: 'Running', healthy: 'Healthy', repaired: 'Repaired', rejected: 'Rejected', failed: 'Failed',
  interrupted: 'Interrupted', needs_human_review: 'Needs review',
};

export function JobStatusBadge({ status }: { status: JobStatus }) {
  return <Badge tone={JOB_STATUS_TONE[status]} dot>{JOB_STATUS_LABEL[status]}</Badge>;
}

export function LiveDot({ tone = 'ok', pulse = true }: { tone?: 'ok' | 'gold' | 'bad' | 'muted'; pulse?: boolean }) {
  const color = { ok: 'bg-ok', gold: 'bg-gold', bad: 'bg-bad', muted: 'bg-ink-4' }[tone];
  return <span className={cx('inline-block size-1.5 rounded-full', color, pulse && 'animate-live')} aria-hidden />;
}

export function Mono({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return <span title={title} className={cx('font-mono text-[12px] tracking-tight', className)}>{children}</span>;
}

export function Label({ children }: { children: ReactNode }) {
  return <div className="text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">{children}</div>;
}

export function Stat({ label, value, hint, accent }: { label: string; value: ReactNode; hint?: ReactNode; accent?: boolean }) {
  return (
    <div className="px-5 py-4">
      <Label>{label}</Label>
      <div className={cx('tabular mt-2 text-[26px] font-semibold leading-none tracking-[-0.03em]', accent ? 'text-gold' : 'text-ink')}>{value}</div>
      {hint && <div className="mt-2 text-xs text-ink-3">{hint}</div>}
    </div>
  );
}

export function Meter({ value, max, tone = 'gold', label }: { value: number; max: number; tone?: 'gold' | 'ok' | 'bad' | 'info'; label?: string }) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const color = { gold: 'bg-gold', ok: 'bg-ok', bad: 'bg-bad', info: 'bg-info' }[tone];
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-line" role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label}>
      <div className={cx('h-full rounded-full transition-[width] duration-500', color)} style={{ width: `${ratio * 100}%` }} />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded bg-raised', className)} aria-hidden />;
}

export function LoadingBlock({ label = 'Loading', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="space-y-2.5 p-5" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className={cx('h-4', index % 2 ? 'w-2/3' : 'w-full')} />)}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      {icon && <div className="mb-3 text-ink-4">{icon}</div>}
      <p className="text-[13px] font-medium text-ink-2">{title}</p>
      {children && <div className="mt-1 max-w-md text-xs leading-relaxed text-ink-3">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Failure state that distinguishes disconnected, unauthorized and request-specific errors. */
export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const kind = error instanceof ApiError ? error.kind : 'server';
  const icon = kind === 'unauthorized' ? <KeyRound className="size-5" /> : kind === 'proxy_offline' ? <PlugZap className="size-5" />
    : kind === 'backend_offline' ? <ServerOff className="size-5" /> : <AlertTriangle className="size-5" />;
  const title = kind === 'unauthorized' ? 'Not authorized' : kind === 'proxy_offline' ? 'Console server disconnected'
    : kind === 'backend_offline' ? 'Tywin API disconnected' : 'Request failed';
  return (
    <div className={cx('flex items-start gap-3', compact ? 'px-5 py-4' : 'px-6 py-10')} role="alert">
      <div className={kind === 'unauthorized' ? 'text-gold' : 'text-bad'}>{icon}</div>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-3">{explain(error)}</p>
      </div>
      {onRetry && <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={onRetry}>Retry</Button>}
    </div>
  );
}

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor: string }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-ink-2">{label}</label>
      {children}
      {error ? <p className="mt-1.5 text-xs text-bad" role="alert">{error}</p> : hint ? <p className="mt-1.5 text-xs text-ink-3">{hint}</p> : null}
    </div>
  );
}

const inputClass = 'h-8 w-full rounded-md border bg-canvas px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-colors focus:outline-none';

export function Input({ invalid, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input aria-invalid={invalid || undefined} className={cx(inputClass, invalid ? 'border-bad/60' : 'border-line focus:border-gold-line', className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(/(?:^|\s)w-/.test(className ?? '') ? inputClass.replace('w-full ', '') : inputClass, 'appearance-none border-line bg-[length:10px] bg-[right_0.6rem_center] bg-no-repeat pr-7 focus:border-gold-line', className)}
      style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%237A7F8A' fill='none' stroke-width='1.4'/%3E%3C/svg%3E\")" }}
      {...rest}>
      {children}
    </select>
  );
}

export function KeyValue({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-6 gap-y-2 text-xs">
      {items.map(([key, value], index) => (
        <div key={index} className="contents">
          <dt className="text-ink-3">{key}</dt>
          <dd className="min-w-0 break-words text-ink-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
