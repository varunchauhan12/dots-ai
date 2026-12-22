import { X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { EASE, cx } from './ui.tsx';

/** Modal dialog or side drawer. Closes on Escape and backdrop click; restores focus on close. */
export function Dialog({ title, subtitle, onClose, children, footer, variant = 'modal', busy, size = 'md' }: {
  title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; variant?: 'modal' | 'drawer'; busy?: boolean;
  size?: 'md' | 'lg' | 'xl';
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Parents re-render on every data refresh with a new onClose; read the latest values from a ref so focus
  // is moved only once, when the dialog opens, and never jumps back to the first field while it is in use.
  const latest = useRef({ onClose, busy });
  latest.current = { onClose, busy };

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = panel.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    (focusable ?? panel.current)?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !latest.current.busy) latest.current.onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); previous?.focus?.(); };
  }, []);

  const drawer = variant === 'drawer';
  return (
    <div className={cx('fixed inset-0 z-50 flex', drawer ? 'justify-end' : 'items-center justify-center p-4 sm:p-6')}>
      <motion.div className="absolute inset-0 bg-[#07080a]/70 backdrop-blur-[2px]" aria-hidden onClick={() => { if (!busy) onClose(); }}
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }} />
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        initial={drawer ? { x: 24, opacity: 0 } : { y: 8, scale: 0.985, opacity: 0 }}
        animate={drawer ? { x: 0, opacity: 1 } : { y: 0, scale: 1, opacity: 1 }}
        transition={{ duration: 0.24, ease: EASE }}
        className={cx(
          'relative flex flex-col border-white/[0.07] bg-surface shadow-[0_24px_80px_-12px_rgba(0,0,0,0.7)] focus:outline-none',
          drawer ? 'h-full w-full max-w-xl border-l'
            : cx('max-h-[90vh] w-full rounded-xl border', size === 'xl' ? 'max-w-5xl' : size === 'lg' ? 'max-w-3xl' : 'max-w-lg'),
        )}
      >
        <header className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
            {subtitle && <div className="mt-0.5 text-xs text-ink-3">{subtitle}</div>}
          </div>
          <button data-close type="button" onClick={onClose} disabled={busy} aria-label="Close"
            className="rounded-md p-1 text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40">
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 border-t border-white/[0.05] px-5 py-3">{footer}</footer>}
      </motion.div>
    </div>
  );
}
