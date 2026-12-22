import { KeyRound, PlugZap, RefreshCw, ServerOff, Settings2 } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useConnection, type ConnectionState } from '../hooks/connection.tsx';
import { focusShift, useShifts } from '../hooks/data.tsx';
import { shortId } from '../lib/format.ts';
import { Button, EASE, LiveDot, Tip, cx } from './ui.tsx';
import { HaloTabs, HaloTabsIndicator, HaloTabsList, HaloTabsTrigger } from './vendor/halo-tabs.tsx';

/** Primary navigation, rendered as Cult UI Halo Tabs whose triggers are router links. */
export const NAV: { to: string; label: string; short: string }[] = [
  { to: '/', label: 'Mission Control', short: 'Overview' },
  { to: '/repositories', label: 'Repositories', short: 'Repos' },
  { to: '/pull-requests', label: 'Pull Requests', short: 'PRs' },
  { to: '/repairs', label: 'Repairs', short: 'Repairs' },
  { to: '/activity', label: 'Activity', short: 'Activity' },
  { to: '/time-machine', label: 'Time Machine', short: 'Time' },
  { to: '/brief', label: 'Morning Brief', short: 'Brief' },
];

/** The nav item a path belongs to (Repair Review details live under /repairs/:id). */
export function sectionFor(pathname: string): string | null {
  if (pathname === '/') return '/';
  return NAV.find((item) => item.to !== '/' && (pathname === item.to || pathname.startsWith(`${item.to}/`)))?.to ?? null;
}

function Wordmark() {
  return (
    <NavLink to="/" className="flex shrink-0 items-center gap-2 rounded-md" aria-label="Tywin home">
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect x="0.5" y="0.5" width="31" height="31" rx="8" fill="#1B1E23" stroke="rgba(255,255,255,0.08)" />
        <path d="M9 10.5h14M16 10.5v12" stroke="#D5BC86" strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="16" cy="24.2" r="1.3" fill="#D5BC86" opacity="0.6" />
      </svg>
      <span className="hidden text-[15px] font-semibold tracking-[-0.02em] text-ink sm:inline">Tywin</span>
    </NavLink>
  );
}

/** Halo Tabs as navigation: the active tab follows the route, so direct links, history and keyboard focus keep working. */
function Navigation() {
  const { pathname } = useLocation();
  const value = sectionFor(pathname);
  return (
    <nav aria-label="Primary" className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
      <HaloTabs value={value} className="w-auto flex-none gap-0">
        <HaloTabsList variant="pill" className="mx-auto flex-nowrap p-0.5">
          {NAV.map((item) => (
            <HaloTabsTrigger key={item.to} value={item.to} nativeButton={false}
              render={<NavLink to={item.to} end={item.to === '/'} />}
              className="h-7 min-h-7 px-3 py-0 text-[12.5px] text-ink-3 hover:text-ink-2 data-active:text-ink group-data-[variant=pill]/halo-tabs-list:px-3 group-data-[variant=pill]/halo-tabs-list:py-0">
              <span className="hidden md:inline">{item.label}</span>
              <span className="md:hidden">{item.short}</span>
            </HaloTabsTrigger>
          ))}
          {value && <HaloTabsIndicator variant="pill" />}
        </HaloTabsList>
      </HaloTabs>
    </nav>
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
    <Tip content={<>{connection.label}{status?.upstream ? <> · <span className="font-mono">{status.upstream}</span></> : null}{status?.latencyMs != null && state === 'online' ? ` · ${status.latencyMs} ms` : ''}</>}>
      <span className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-2xs text-ink-3" tabIndex={0} aria-label={connection.label}>
        <LiveDot tone={connection.tone} pulse={state === 'online'} />
        <span className="hidden lg:inline">{connection.label}</span>
      </span>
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
  if (!shift || shift.persisted.endedAt !== undefined) return <span className="hidden text-2xs text-ink-4 xl:inline">No active shift</span>;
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
      <div className="flex min-h-screen flex-col">
        <header data-app-header className="sticky top-0 z-40 border-b border-white/[0.05] bg-canvas/85 backdrop-blur-md">
          <div className="mx-auto flex h-14 w-full max-w-[1360px] items-center gap-3 px-4 sm:px-6">
            <Wordmark />
            <Navigation />
            <div className="flex shrink-0 items-center gap-1">
              <ShiftIndicator />
              <ConnectionIndicator />
              <NavLink to="/settings" aria-label="Settings"
                className={({ isActive }) => cx('grid size-8 place-items-center rounded-lg transition-colors', isActive ? 'bg-raised text-gold' : 'text-ink-3 hover:bg-raised hover:text-ink')}>
                <Settings2 className="size-4" />
              </NavLink>
            </div>
          </div>
          <ConnectionBanner />
        </header>
        <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-6 sm:px-6">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={sectionFor(location.pathname) ?? location.pathname}
              initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.2, ease: EASE }}>
              <Outlet />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </MotionConfig>
  );
}
