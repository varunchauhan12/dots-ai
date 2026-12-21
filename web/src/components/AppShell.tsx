import {
  Activity, FileDiff, FolderGit2, GitPullRequest, History, KeyRound, LayoutGrid, PlugZap, RefreshCw, ServerOff, Settings2, Sunrise,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { NavLink, Outlet } from 'react-router';
import { focusShift, useShifts } from '../hooks/data.tsx';
import { useConnection, type ConnectionState } from '../hooks/connection.tsx';
import { shortId } from '../lib/format.ts';
import { Button, LiveDot, cx } from './ui.tsx';

const NAV: { to: string; label: string; icon: ReactNode; end?: boolean }[] = [
  { to: '/', label: 'Mission Control', icon: <LayoutGrid className="size-4" />, end: true },
  { to: '/repositories', label: 'Repositories', icon: <FolderGit2 className="size-4" /> },
  { to: '/pull-requests', label: 'Pull Requests', icon: <GitPullRequest className="size-4" /> },
  { to: '/repairs', label: 'Repair Review', icon: <FileDiff className="size-4" /> },
  { to: '/activity', label: 'Agent Activity', icon: <Activity className="size-4" /> },
  { to: '/time-machine', label: 'Time Machine', icon: <History className="size-4" /> },
  { to: '/brief', label: 'Morning Brief', icon: <Sunrise className="size-4" /> },
];

function Wordmark() {
  return (
    <div className="flex items-center gap-2.5 px-2">
      <svg viewBox="0 0 32 32" className="size-6" aria-hidden>
        <rect x="0.5" y="0.5" width="31" height="31" rx="6.5" fill="#15181D" stroke="#292D35" />
        <path d="M9 10h14M16 10v13" stroke="#D6BC87" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
      <div className="leading-none">
        <div className="text-[14px] font-semibold tracking-[-0.01em] text-ink">Tywin</div>
        <div className="mt-1 text-2xs text-ink-4">Autonomous maintenance</div>
      </div>
    </div>
  );
}

function NavItem({ to, label, icon, end }: { to: string; label: string; icon: ReactNode; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) => cx(
        'group relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors duration-150',
        isActive ? 'bg-raised text-ink' : 'text-ink-3 hover:bg-raised/60 hover:text-ink-2',
      )}
    >
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute inset-y-1.5 left-0 w-px bg-gold" aria-hidden />}
          <span className={isActive ? 'text-gold' : 'text-ink-4 group-hover:text-ink-3'}>{icon}</span>
          {label}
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

function ConnectionBanner() {
  const { state, status, recheck } = useConnection();
  if (state === 'online' || state === 'checking') return null;
  const content = {
    proxy_offline: { icon: <PlugZap className="size-4" />, text: 'The console server is not responding. Restart it from web/ with `npm run dev` or `npm start`.' },
    backend_offline: { icon: <ServerOff className="size-4" />, text: `The Tywin API at ${status?.upstream ?? '127.0.0.1:4317'} is not reachable. Start it with \`npm run api\` from the repository root. Data shown below may be stale.` },
    unauthorized: { icon: <KeyRound className="size-4" />, text: 'The Tywin API rejected the console token. Start both processes with the same TYWIN_API_TOKEN.' },
  }[state];
  return (
    <div role="alert" className={cx('flex items-center gap-3 border-b px-6 py-2.5 text-xs',
      state === 'unauthorized' ? 'border-gold-line bg-gold-soft text-gold' : 'border-bad/25 bg-bad-soft text-bad')}>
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
    <NavLink to="/" className="flex items-center gap-2 text-xs text-ink-2 hover:text-ink">
      <LiveDot tone={running ? 'gold' : 'muted'} pulse={running} />
      <span>{running ? 'Shift running' : 'Unfinished shift'}</span>
      <span className="font-mono text-ink-4">{shortId(shift.persisted.id)}</span>
    </NavLink>
  );
}

export function AppShell() {
  const { state, status } = useConnection();
  const connection = CONNECTION[state];
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-[232px] shrink-0 flex-col border-r border-line bg-canvas px-3 py-5">
        <Wordmark />
        <nav className="mt-8 space-y-0.5" aria-label="Primary">
          {NAV.map((item) => <NavItem key={item.to} {...item} />)}
        </nav>
        <div className="mt-auto space-y-0.5">
          <NavItem to="/settings" label="Settings" icon={<Settings2 className="size-4" />} />
          <div className="mt-3 flex items-center gap-2 border-t border-line px-2.5 pt-4 text-2xs text-ink-3" title={status?.upstream}>
            <LiveDot tone={connection.tone} pulse={state === 'online'} />
            <span>{connection.label}</span>
            {status?.latencyMs != null && state === 'online' && <span className="ml-auto font-mono text-ink-4">{status.latencyMs}ms</span>}
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-30 border-b border-line bg-canvas">
          <div className="flex h-12 items-center justify-end gap-4 px-8">
            <ShiftIndicator />
          </div>
          <ConnectionBanner />
        </div>
        <main className="mx-auto w-full max-w-[1320px] flex-1 px-8 py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
