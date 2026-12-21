import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cx } from './ui.tsx';

/** Modal dialog or side drawer. Closes on Escape and backdrop click; restores focus on close. */
export function Dialog({ title, subtitle, onClose, children, footer, variant = 'modal', busy }: {
  title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; variant?: 'modal' | 'drawer'; busy?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = panel.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    (focusable ?? panel.current)?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); previous?.focus?.(); };
  }, [onClose, busy]);

  return (
    <div className={cx('fixed inset-0 z-50 flex bg-canvas/70', variant === 'drawer' ? 'justify-end' : 'items-center justify-center p-6')}>
      <div className="absolute inset-0" aria-hidden onClick={() => { if (!busy) onClose(); }} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'relative flex animate-fade-in flex-col border-line bg-surface shadow-[0_24px_64px_rgba(0,0,0,0.5)] focus:outline-none',
          variant === 'drawer' ? 'h-full w-full max-w-xl border-l' : 'max-h-[88vh] w-full max-w-lg rounded-lg border',
        )}
      >
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <h2 id={titleId} className="text-[15px] font-medium tracking-tight text-ink">{title}</h2>
            {subtitle && <div className="mt-0.5 text-xs text-ink-3">{subtitle}</div>}
          </div>
          <button data-close type="button" onClick={onClose} disabled={busy} aria-label="Close"
            className="rounded p-1 text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40">
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}
