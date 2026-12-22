import { Search, ShieldCheck, Wrench } from 'lucide-react';
import type { ReactNode } from 'react';
import { ROLE_LABELS } from '../lib/events.ts';
import { cx } from './ui.tsx';

/** Distinct, consistent identities for the Tirion specialists across Repairs and Activity. */
export const ROLE_IDENTITY: Record<string, { label: string; icon: ReactNode; text: string; tile: string; bar: string }> = {
  investigator: { label: 'Investigator', icon: <Search className="size-3.5" />, text: 'text-info', tile: 'border-info/30 bg-info-soft text-info', bar: 'bg-info' },
  repair_engineer: { label: 'Repair engineer', icon: <Wrench className="size-3.5" />, text: 'text-gold', tile: 'border-gold-line bg-gold-soft text-gold', bar: 'bg-gold' },
  reviewer: { label: 'Reviewer', icon: <ShieldCheck className="size-3.5" />, text: 'text-ok', tile: 'border-ok/30 bg-ok-soft text-ok', bar: 'bg-ok' },
};

export function roleIdentity(role: string) {
  return ROLE_IDENTITY[role] ?? { label: ROLE_LABELS[role] ?? role, icon: null, text: 'text-ink-2', tile: 'border-line bg-raised text-ink-2', bar: 'bg-ink-3' };
}

export function RoleAvatar({ role, className }: { role: string; className?: string }) {
  const identity = roleIdentity(role);
  return <span className={cx('grid size-7 shrink-0 place-items-center rounded-lg border', identity.tile, className)} aria-hidden>{identity.icon}</span>;
}
