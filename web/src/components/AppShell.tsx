import {
  Activity, FileDiff, FolderGit2, GitPullRequest, History, KeyRound, LayoutGrid, PlugZap, RefreshCw, ServerOff, Settings2, Sunrise,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useConnection, type ConnectionState } from '../hooks/connection.tsx';
import { focusShift, useShifts } from '../hooks/data.tsx';
import { shortId } from '../lib/format.ts';
import { Button, EASE, LiveDot, Tip, cx } from './ui.tsx';

/** The original Tywin sidebar navigation, kept as the primary navigation. */
export const NAV: { to: string; label: string; icon: ReactNode }[] = [
  { to: '/', label: 'Mission Control', icon: <LayoutGrid className="size-4" /> },
  { to: '/repositories', label: 'Repositories', icon: <FolderGit2 className="size-4" /> },
  { to: '/pull-requests', label: 'Pull Requests', icon: <GitPullRequest className="size-4" /> },
  { to: '/repairs', label: 'Repair Review', icon: <FileDiff className="size-4" /> },
  { to: '/activity', label: 'Agent Activity', icon: <Activity className="size-4" /> },
  { to: '/time-machine', label: 'Time Machine', icon: <History className="size-4" /> },
  { to: '/brief', label: 'Morning Brief', icon: <Sunrise className="size-4" /> },
];

/** The nav item a path belongs to (Repair Review details live under /repairs/:id). */
export function sectionFor(pathname: string): string | null {
  if (pathname === '/') return '/';
  return NAV.find((item) => item.to !== '/' && (pathname === item.to || pathname.startsWith(`${item.to}/`)))?.to ?? null;
}

function Wordmark() {
  return (
    <NavLink to="/" className="flex items-center gap-2.5 rounded-md px-2" aria-label="Tywin home">
      <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden>
        <rect x="0.5" y="0.5" width="31" height="31" rx="8" fill="#1B1E23" stroke="rgba(255,255,255,0.08)" />
        <path d="M9 10.5h14M16 10.5v12" stroke="#D5BC86" strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="16" cy="24.2" r="1.3" fill="#D5BC86" opacity="0.6" />
      </svg>
      <div className="hidden leading-none lg:block">
        <div className="text-[14px] font-semibold tracking-[-0.01em] text-ink">Tywin</div>
        <div className="mt-1 text-2xs text-ink-4">Autonomous maintenance</div>
      </div>
    </NavLink>
  );
}

/** Sidebar item. Below the lg breakpoint the sidebar collapses to icons, with the label kept for assistive tech and as a tooltip. */
function NavItem({ to, label, icon }: { to: string; label: string; icon: ReactNode }) {
  return (
    <NavLink to={to} end={to === '/'} title={label}
      className={({ isActive }) => cx(
        'group relative flex h-8 items-center justify-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors duration-150 lg:justify-start',
        isActive ? 'bg-raised text-ink' : 'text-ink-3 hover:bg-raised/60 hover:text-ink-2',
      )}>
      {({ isActive }) => (
        <>
          {isActive && <motion.span layoutId="sidebar-active" className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-gold" aria-hidden transition={{ duration: 0.25, ease: EASE }} />}
          <span className={isActive ? 'text-gold' : 'text-ink-4 group-hover:text-ink-3'}>{icon}</span>
          <span className="sr-only lg:not-sr-only">{label}</span>
        </>
      )}
    </NavLink>
  );
}

const CONNECTION: Record<ConnectionState, { label: string; tone: 'ok' | 'gold' | 'bad' | 'muted' }> = {
  checking: { label: 'Connecting', tone: 'muted' },
  online: { label: 'API connected', tone: 'ok' },
  proxy_offline: { label: 'Console offline', tone: 'bad' },
  backend_offline: { label: 'API offline', tone: 'bad' },
  unauthorized: { label: 'Unauthorized', tone: 'gold' },
};

function ConnectionIndicator() {
  const { state, status } = useConnection();
  const connection = CONNECTION[state];
  return (
    <Tip content={<>{connection.label}{status?.upstream ? <> · <span className="font-mono">{status.upstream}</span></> : null}{status?.latencyMs != null && state === 'online' ? ` · ${status.latencyMs} ms` : ''}</>}
      trigger={<button type="button" aria-label={connection.label}
        className="mt-3 flex w-full items-center justify-center gap-2 border-t border-line px-2.5 pt-4 text-2xs text-ink-3 lg:justify-start" />}>
      <LiveDot tone={connection.tone} pulse={state === 'online'} />
      <span className="sr-only lg:not-sr-only">{connection.label}</span>
      {status?.latencyMs != null && state === 'online' && <span className="ml-auto hidden font-mono text-ink-4 lg:inline">{status.latencyMs}ms</span>}
    </Tip>
  );
}

function ConnectionBanner() {
  const { state, status, recheck } = useConnection();
  if (state === 'online' || state === 'checking') return null;
  const content = {
    proxy_offline: { icon: <PlugZap className="size-4" />, text: 'The console server is not responding. Restart it from web/ with `npm run dev` or `npm start`.' },
    backend_offline: { icon: <ServerOff className="size-4" />, text: `The Tywin API at ${status?.upstream ?? '127.0.0.1:4317'} is not reachable. Start it with \`npm run api\` from the repository root. Data shown below may be stale.` },
    unauthorized: { icon: <KeyRound className="size-4" />, text: 'The Tywin API rejected the console token. Start both processes with the same TYWIN_API_TOKEN.' },
  }[state];
  return (
    <div role="alert" className={cx('flex items-center gap-3 border-t px-6 py-2 text-xs',
      state === 'unauthorized' ? 'border-gold-line bg-gold-soft text-gold' : 'border-bad/20 bg-bad-soft text-bad')}>
      {content.icon}
      <span className="flex-1 text-ink-2">{content.text}</span>
      <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={recheck}>Check again</Button>
    </div>
  );
}

function ShiftIndicator() {
  const { data } = useShifts();
  const shift = focusShift(data);
  if (!shift || shift.persisted.endedAt !== undefined) return <span className="text-xs text-ink-4">No active shift</span>;
  const running = shift.process === 'running_here';
  return (
    <NavLink to="/" className="flex h-7 items-center gap-1.5 rounded-lg border border-gold-line bg-gold-soft px-2 text-2xs text-gold">
      <LiveDot tone={running ? 'gold' : 'muted'} pulse={running} />
      <span className="hidden sm:inline">{running ? 'Shift running' : 'Unfinished shift'}</span>
      <span className="font-mono text-gold/70">{shortId(shift.persisted.id)}</span>
    </NavLink>
  );
}

export function AppShell() {
  const location = useLocation();
  return (
    <MotionConfig reducedMotion="user">
      <div className="flex min-h-screen">
        <aside data-app-header className="sticky top-0 flex h-screen w-14 shrink-0 flex-col border-r border-line bg-canvas px-2 py-5 lg:w-[232px] lg:px-3">
          <Wordmark />
          <nav className="mt-8 space-y-0.5" aria-label="Primary">
            {NAV.map((item) => <NavItem key={item.to} {...item} />)}
          </nav>
          <div className="mt-auto space-y-0.5">
            <NavItem to="/settings" label="Settings" icon={<Settings2 className="size-4" />} />
            <ConnectionIndicator />
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header data-app-header className="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur-md">
            <div className="flex h-12 items-center justify-end gap-4 px-4 sm:px-8">
              <ShiftIndicator />
            </div>
            <ConnectionBanner />
          </header>
          <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 sm:px-8 sm:py-8">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={sectionFor(location.pathname) ?? location.pathname}
                initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.2, ease: EASE }}>
                <Outlet />
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
    </MotionConfig>
  );
}
