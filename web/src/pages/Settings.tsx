import { KeyRound, Lock, Network, RefreshCw, ShieldCheck } from 'lucide-react';
import { ChannelStatus } from '../components/notifications.tsx';
import { useResource } from '../hooks/useResource.ts';
import { useState, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import type { Repository } from '../api/types.ts';
import { Badge, Button, EmptyState, ErrorState, InfoTip, KeyValue, LiveDot, LoadingBlock, Mono, PageHeader, Panel, PanelHeader } from '../components/ui.tsx';
import { useConnection } from '../hooks/connection.tsx';
import { useRepositories } from '../hooks/data.tsx';
import { dateTime } from '../lib/format.ts';
import { explain } from '../lib/messages.ts';

function MonitoringRow({ repository, onChanged }: { repository: Repository; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <li className="flex items-center gap-3 px-5 py-3">
      <Mono className="text-ink">{repository.name}</Mono>
      <Badge tone={repository.enabled ? 'ok' : 'muted'} dot>{repository.enabled ? 'Monitoring' : 'Paused'}</Badge>
      {failure && <span className="text-xs text-bad" role="alert">{failure}</span>}
      <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-ink-3">
        {repository.enabled ? 'Enabled' : 'Paused'}
        <button type="button" role="switch" aria-checked={repository.enabled} aria-label={`Monitor ${repository.name}`} disabled={busy}
          onClick={async () => {
            setBusy(true); setFailure(null);
            try { await api.setRepositoryEnabled(repository.id, !repository.enabled); onChanged(); }
            catch (error) { setFailure(explain(error)); }
            finally { setBusy(false); }
          }}
          className={`relative h-[18px] w-8 rounded-full border transition-colors disabled:opacity-50 ${repository.enabled ? 'border-gold-line bg-gold-soft' : 'border-line bg-canvas'}`}>
          <span className={`absolute top-[2px] size-3 rounded-full transition-all ${repository.enabled ? 'left-[15px] bg-gold' : 'left-[2px] bg-ink-4'}`} />
        </button>
      </label>
    </li>
  );
}

function ReadOnly() {
  return <Badge tone="muted"><Lock className="size-3" /> Read-only</Badge>;
}

function Fact({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 text-gold">{icon}</span>
      <div><p className="text-[13px] text-ink">{title}</p><p className="mt-0.5 text-xs leading-relaxed text-ink-3">{children}</p></div>
    </div>
  );
}

export function Settings() {
  const { state, status, recheck } = useConnection();
  const repositories = useRepositories();
  const notifications = useResource('notifications', api.notifications);
  const label = { checking: 'Checking', online: 'Connected', proxy_offline: 'Console server offline', backend_offline: 'API unreachable', unauthorized: 'Token rejected' }[state];

  return (
    <div>
      <PageHeader title="Settings" description={<span className="inline-flex items-center gap-1.5">Only what the Tywin API supports is editable here
        <InfoTip>Policies, aliases, tokens, destinations and ports are configured by the operator on the server, so this console shows them read-only.</InfoTip></span>} />
      <div className="grid max-w-5xl items-start gap-5 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Connection" actions={<Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={recheck}>Check</Button>} />
          <div className="px-5 pb-5">
            <KeyValue items={[
              ['Status', <span className="flex items-center gap-2"><LiveDot tone={state === 'online' ? 'ok' : state === 'unauthorized' ? 'gold' : state === 'checking' ? 'muted' : 'bad'} pulse={false} />{label}</span>],
              ['Tywin API', <Mono>{status?.upstream ?? '—'}</Mono>],
              ['Console', <Mono>{window.location.origin}</Mono>],
              ['Latency', status?.latencyMs != null ? `${status.latencyMs} ms` : '—'],
              ['Last checked', status ? dateTime(status.checkedAt) : '—'],
            ]} />
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Security" actions={<ReadOnly />} info="How this console reaches the API. These guarantees are enforced by the console server and the API, not by this page." />
          <div className="space-y-4 px-5 pb-5">
            <Fact icon={<KeyRound className="size-4" />} title="Bearer token stays on the server">The console server reads TYWIN_API_TOKEN at startup and injects it into proxied requests. It is not in the bundle, the browser, or any log.</Fact>
            <Fact icon={<Network className="size-4" />} title="Loopback only">Both the API and this console bind 127.0.0.1. The proxy only forwards to a loopback API origin.</Fact>
            <Fact icon={<ShieldCheck className="size-4" />} title="Host, Origin and Sec-Fetch-Site checks">Requests with a foreign Host (DNS rebinding), a foreign Origin, or a cross-site fetch are refused. Mutations also need a same-origin Origin and a console header.</Fact>
            <Fact icon={<Lock className="size-4" />} title="Untrusted content rendered as text">Diffs, findings and test failures come from repositories and models. They are shown as text; terminal lines have control characters removed.</Fact>
          </div>
        </Panel>

        <Panel className="lg:col-span-2">
          <PanelHeader title="Morning brief notifications" actions={<ReadOnly />}
            info="Sent once per shift after its brief is saved. Destinations are set in the backend environment and cannot be changed from the browser." />
          {notifications.error && !notifications.data ? <ErrorState error={notifications.error} onRetry={notifications.reload} compact />
            : !notifications.data ? <LoadingBlock rows={2} />
            : (
              <div className="grid divide-y divide-line lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
                <div className="divide-y divide-line">{notifications.data.map((status) => <ChannelStatus key={status.channel} status={status} />)}</div>
                <div className="space-y-2 px-5 py-4 text-xs leading-relaxed text-ink-3">
                  <p className="text-[13px] text-ink">What a notification contains</p>
                  <p>Shift duration and runtime, PR and repair counts, unresolved outcome codes, before and after test totals, recovery counts, SonarQube evidence status and model request usage.</p>
                  <p>It never contains PR titles, source code, diffs, raw test output, specialist text or SonarQube finding paths.</p>
                  <p>Only requests known not to have been delivered are retried. Ambiguous deliveries are recorded and never resent automatically.</p>
                </div>
              </div>
            )}
        </Panel>

        <Panel className="lg:col-span-2">
          <PanelHeader title="Repository monitoring" info="Paused repositories are skipped by discovery. This maps to POST /api/repositories/:id/enable and /pause." />
          {repositories.error && !repositories.data ? <ErrorState error={repositories.error} onRetry={repositories.reload} compact />
            : repositories.loading ? <LoadingBlock rows={2} />
            : !repositories.data?.length ? <EmptyState title="No repositories registered">Register one on the Repositories page.</EmptyState>
            : <ul className="divide-y divide-line">{repositories.data.map((repository) => <MonitoringRow key={repository.id} repository={repository} onChanged={repositories.reload} />)}</ul>}
        </Panel>

        <Panel className="lg:col-span-2">
          <PanelHeader title="Server-side configuration" actions={<ReadOnly />} info="Environment variables read by the API and console server at startup. Not editable through the API." />
          <div className="px-5 pb-5">
            <KeyValue items={[
              [<Mono>TYWIN_API_TOKEN</Mono>, 'Bearer token shared by the API and this console server (32–256 characters).'],
              [<Mono>TYWIN_API_POLICIES</Mono>, 'JSON file mapping policy aliases to operator-approved policy files. Registration accepts aliases only.'],
              [<Mono>TYWIN_API_PORT</Mono>, 'Loopback port of the API (default 4317).'],
              [<Mono>TYWIN_WEB_PORT</Mono>, 'Loopback port of this console (default 4318).'],
              [<Mono>GH_TOKEN</Mono>, 'GitHub credentials used by the API for discovery. Never sent to the browser.'],
              [<Mono>TYWIN_DISCORD_WEBHOOK_URL</Mono>, 'Discord webhook for morning briefs. Backend only; never shown, logged or returned by the API.'],
              [<Mono>TYWIN_DISCORD_INCLUDE_REPOSITORIES</Mono>, 'Set to true to authorize sending repository names to that webhook.'],
            ]} />
          </div>
        </Panel>
      </div>
    </div>
  );
}
