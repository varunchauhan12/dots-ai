import { ArrowRight, Download, FileText, Sunrise } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { api, briefPath } from '../api/client.ts';
import type { MorningBrief as Brief, SonarVerification, TestResult } from '../api/types.ts';
import { DeliveryStatus } from '../components/notifications.tsx';
import { BASELINE_LABEL, SonarLine } from '../components/sonar.tsx';
import { TimingBar } from '../components/charts.tsx';
import { RecoveryList } from '../components/RecoveryList.tsx';
import { Badge, EmptyState, ErrorState, JobStatusBadge, Label, LoadingBlock, Mono, PageHeader, Panel, PanelHeader, Select, Stat } from '../components/ui.tsx';
import { useRepositories, useShifts } from '../hooks/data.tsx';
import { useResource } from '../hooks/useResource.ts';
import { dateTime, duration, humanize, relative, shortId } from '../lib/format.ts';
import { ROLE_LABELS } from '../lib/events.ts';
import { ApiError } from '../api/client.ts';

type Processed = Brief['repositories'][number]['processed'][number];

/** Brief entries carry SonarQube evidence only for runs with a configured project. */
const entrySonar = (entry: Processed): SonarVerification | undefined => ('sonar' in entry ? entry.sonar : undefined);

function SonarSummary({ processed }: { processed: Processed[] }) {
  const evidence = processed.map(entrySonar).filter((value): value is SonarVerification => value !== undefined);
  if (!processed.length) return <EmptyState title="No jobs processed">There is no SonarQube evidence without processed jobs.</EmptyState>;
  if (!evidence.length) return <EmptyState title="No SonarQube evidence">No processed job had a SonarQube project configured.</EmptyState>;
  const count = (status: keyof typeof BASELINE_LABEL) => evidence.filter((item) => item.baseline.status === status).length;
  const gates = evidence.filter((item) => item.baseline.status === 'current' && item.baseline.gate);
  const candidates = evidence.filter((item) => item.candidate === 'not_analyzed').length;
  return (
    <div className="space-y-4 px-5 py-4 text-[13px]">
      <div>
        <Label>Baseline analysis</Label>
        <ul className="mt-2 space-y-1 text-ink-2">
          {(Object.keys(BASELINE_LABEL) as (keyof typeof BASELINE_LABEL)[]).map((status) => (
            <li key={status} className="flex justify-between"><span>{BASELINE_LABEL[status]}</span><span className="tabular text-ink">{count(status)}</span></li>
          ))}
        </ul>
        <p className="mt-2 text-2xs text-ink-4">
          {gates.length ? `Gates on current baselines: ${gates.map((item) => item.baseline.gate).join(', ')}.` : 'No current baseline has a recorded gate.'}
          {' '}{processed.length - evidence.length > 0 && `${processed.length - evidence.length} job(s) had no SonarQube project.`}
        </p>
      </div>
      <div>
        <Label>Repaired-candidate verification</Label>
        <p className="mt-2 text-ink-2"><span className="tabular text-ink">{candidates}</span> repaired candidate{candidates === 1 ? '' : 's'} not analyzed by SonarQube.</p>
        <p className="mt-1 text-2xs text-ink-4">Repairs are test-verified only. A baseline gate never certifies a repaired candidate.</p>
      </div>
    </div>
  );
}

function testsLine(results: TestResult[]): string {
  if (!results.length) return 'not recorded';
  return results.map((result) => `${result.failed} failing of ${result.total}`).join(' · ');
}

function findingSummary(output: unknown): string {
  if (Array.isArray(output)) return `${output.length} proposed edit${output.length === 1 ? '' : 's'}`;
  const value = output as { rootCause?: string; findings?: string[]; verdict?: string; edits?: unknown[] } | null;
  if (value?.rootCause) return value.rootCause;
  if (value?.verdict) return `${value.verdict}${value.findings?.length ? ` — ${value.findings[0]}` : ''}`;
  if (value?.edits) return `${value.edits.length} proposed edit${value.edits.length === 1 ? '' : 's'}`;
  return 'See artifact';
}

function JobEntry({ entry }: { entry: Processed }) {
  const { job } = entry;
  const before = entry.baseline.reduce((sum, test) => sum + test.failed, 0);
  const after = entry.validation.reduce((sum, test) => sum + test.failed, 0);
  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Mono className="text-ink-3">#{job.number}</Mono>
        <Link to={`/repairs/${job.id}`} className="text-[13px] font-medium text-ink hover:text-gold">{job.title}</Link>
        <JobStatusBadge status={job.status} />
        {!job.current && <Badge tone="muted">Historical</Badge>}
        <span className="ml-auto text-xs text-ink-3">{humanize(entry.outcome ?? (entry.settled ? null : 'unresolved'))} · {entry.attempts} attempt{entry.attempts === 1 ? '' : 's'}</span>
      </div>
      <div className="mt-3 grid gap-4 md:grid-cols-[220px_1fr]">
        <div>
          <Label>Tests</Label>
          <div className="mt-1.5 flex items-center gap-2 text-[13px]">
            <span className={entry.baseline.length ? (before ? 'text-bad' : 'text-ok') : 'text-ink-4'}>{entry.baseline.length ? `${before} failing` : '—'}</span>
            <ArrowRight className="size-3.5 text-ink-4" />
            <span className={entry.validation.length ? (after ? 'text-bad' : 'text-ok') : 'text-ink-4'}>{entry.validation.length ? `${after} failing` : 'not run'}</span>
          </div>
          <div className="mt-1 text-2xs text-ink-4" title={`Before: ${testsLine(entry.baseline)} · After: ${testsLine(entry.validation)}`}>
            {entry.baseline[0] ? `${entry.baseline[0].total} tests` : ''}
          </div>
        </div>
        <div className="min-w-0 space-y-1.5">
          {entry.findings.length === 0 ? <p className="text-xs text-ink-3">No specialist handoffs.</p> : entry.findings.map((finding) => (
            <p key={finding.role} className="text-xs leading-relaxed text-ink-2">
              <span className="text-ink-3">{ROLE_LABELS[finding.role] ?? finding.role}:</span> {findingSummary(finding.output)}
            </p>
          ))}
          <div className="pt-1"><SonarLine verification={entrySonar(entry)} /></div>
          {entry.diff && <Link to={`/repairs/${job.id}`} className="inline-flex items-center gap-1 text-xs text-gold hover:text-gold-bright">Review verified, unapplied repair <ArrowRight className="size-3" /></Link>}
        </div>
      </div>
    </li>
  );
}

export function MorningBrief() {
  const [params, setParams] = useSearchParams();
  const shifts = useShifts();
  const registered = useRepositories();
  const ended = shifts.data?.filter((view) => view.persisted.endedAt !== undefined) ?? [];
  const shiftId = params.get('shift') ?? ended[0]?.persisted.id ?? shifts.data?.[0]?.persisted.id ?? null;
  const repository = params.get('repository') ?? '';
  const brief = useResource(shiftId ? `brief:${shiftId}:${repository}` : null, () => api.brief(shiftId!, repository || undefined));
  const delivery = useResource(shiftId ? `notifications:${shiftId}` : null, () => api.shiftNotifications(shiftId!), { intervalMs: 10_000 });
  const channels = useResource('notifications', api.notifications);
  const shift = shifts.data?.find((view) => view.persisted.id === shiftId);
  const repoOptions = [...new Set([...(shift?.persisted.config.repositories ?? []), ...(registered.data?.map((repo) => repo.name) ?? [])])]
    .sort((left, right) => left.localeCompare(right));
  const set = (key: string, value: string) => { const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); setParams(next, { replace: true }); };

  const notPublished = brief.error instanceof ApiError && brief.error.code === 'artifact_not_found';
  const repoMissing = brief.error instanceof ApiError && brief.error.code === 'repository_not_found';
  const data = brief.data;
  const processed = data?.repositories.flatMap((group) => group.processed) ?? [];
  const repairs = processed.filter((entry) => entry.diff).length;

  return (
    <div>
      <PageHeader title="Morning Brief"
        description="The report a shift publishes when it ends: what was discovered, what was repaired with evidence, what still needs a human, and what was recovered."
        actions={shiftId && data && <>
          <a href={briefPath(shiftId, { repository: repository || undefined, format: 'md' })} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-[13px] text-ink hover:border-line-strong"><FileText className="size-3.5" /> Markdown</a>
          <a href={briefPath(shiftId, { repository: repository || undefined, download: true })} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-[13px] text-ink hover:border-line-strong"><Download className="size-3.5" /> JSON</a>
        </>} />

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Select aria-label="Shift" value={shiftId ?? ''} onChange={(event) => set('shift', event.target.value)} className="w-72">
          {!shifts.data?.length && <option value="">No shifts</option>}
          {shifts.data?.map((view) => (
            <option key={view.persisted.id} value={view.persisted.id}>
              {shortId(view.persisted.id)} · {dateTime(view.persisted.startedAt)}{view.persisted.endedAt === undefined ? ' · unfinished' : ''}
            </option>
          ))}
        </Select>
        <Select aria-label="Repository filter" value={repository} onChange={(event) => set('repository', event.target.value)} className="w-60">
          <option value="">All repositories</option>
          {repoOptions.map((name) => <option key={name} value={name}>{name}</option>)}
        </Select>
        {repository && <span className="text-xs text-ink-3">Filtered on the server. Budget and timing remain shift-wide.</span>}
      </div>

      {shifts.error && !shifts.data ? <Panel><ErrorState error={shifts.error} onRetry={shifts.reload} /></Panel>
        : shifts.loading ? <Panel><LoadingBlock rows={6} /></Panel>
        : !shiftId ? <Panel><EmptyState icon={<Sunrise className="size-5" />} title="No shifts yet">A brief is published when a shift ends.</EmptyState></Panel>
        : notPublished ? <Panel><EmptyState icon={<Sunrise className="size-5" />} title="Brief not published yet">
            {shift?.persisted.endedAt === undefined ? 'This shift has not ended. Its brief is written when it finishes.' : 'No brief was saved for this shift.'}
          </EmptyState></Panel>
        : repoMissing ? <Panel><EmptyState title={`No results for ${repository}`}>This brief has no section for the selected repository.</EmptyState></Panel>
        : brief.error && !data ? <Panel><ErrorState error={brief.error} onRetry={brief.reload} /></Panel>
        : !data ? <Panel><LoadingBlock rows={8} label="Loading brief" /></Panel>
        : (
          <div className="space-y-6">
            <Panel>
              <div className="border-b border-line px-6 py-5">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2 className="text-[17px] font-medium tracking-tight">{new Date(data.startedAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
                  <Mono className="text-ink-3">{data.shiftId}</Mono>
                </div>
                <p className="mt-1.5 text-[13px] text-ink-3">
                  {dateTime(data.startedAt)} to {data.endedAt ? dateTime(data.endedAt) : 'still running'} · ended: {humanize(data.reason ?? 'running')}
                  {data.endedAt && ` · ${relative(data.endedAt)}`}
                </p>
              </div>
              <div className="grid divide-y divide-line sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
                <Stat label="Jobs processed" value={processed.length} hint={`${data.repositories.reduce((sum, group) => sum + group.discovered.length, 0)} revisions discovered`} />
                <Stat label="Verified repairs" value={repairs} accent hint="Unapplied patches with passing tests" />
                <Stat label="Unresolved" value={data.unresolved.length} hint="Need follow-up" />
                <Stat label="Recovery events" value={data.recovery.length} hint="Interruptions and recoveries" />
              </div>
              <div className="grid gap-6 border-t border-line px-6 py-5 md:grid-cols-2">
                <div>
                  <Label>Time accounting</Label>
                  <div className="mt-3"><TimingBar executionMs={data.timing.executionMs} idleMs={data.timing.idleMs} downtimeMs={data.timing.downtimeMs} /></div>
                  <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs" aria-label="Duration evidence">
                    <dt className="text-ink-3">Wall clock</dt>
                    <dd className="tabular text-ink-2">{data.endedAt ? duration(Date.parse(data.endedAt) - Date.parse(data.startedAt)) : 'Not ended'}</dd>
                    <dt className="text-ink-3">Scheduler runtime</dt>
                    <dd className="tabular text-ink-2">{duration(data.timing.executionMs + data.timing.idleMs)} <span className="text-ink-4">(execution + idle)</span></dd>
                    <dt className="text-ink-3">Configured window</dt>
                    <dd className="tabular text-ink-2">{shift ? duration(shift.persisted.config.durationSeconds * 1000) : '—'}</dd>
                  </dl>
                  <p className="mt-2 text-2xs text-ink-4">Persisted by the scheduler. Downtime is time between the last recorded heartbeat and a resume.</p>
                </div>
                <div>
                  <Label>Model requests</Label>
                  <p className="mt-3 text-[13px] text-ink-2">
                    <span className="tabular text-ink">{data.modelRequests.observed}</span> observed · <span className="tabular text-ink">{data.modelRequests.budgetCharged}</span> of {data.modelRequests.ceiling} charged
                    {data.modelRequests.attemptsWithoutCount > 0 && ` · ${data.modelRequests.attemptsWithoutCount} attempt(s) without a count`}
                  </p>
                  <p className="mt-1 text-2xs text-ink-4">Total execution {duration(data.timing.executionMs)}</p>
                </div>
              </div>
            </Panel>

            {data.repositories.map((group) => (
              <Panel key={group.repository}>
                <PanelHeader title={<Mono className="text-[13px]">{group.repository}</Mono>}
                  subtitle={`${group.discovered.length} revision(s) discovered · ${group.processed.length} job(s) selected`} />
                {group.processed.length === 0 ? <p className="px-5 py-4 text-xs text-ink-3">No jobs were selected for this repository.</p>
                  : <ul className="divide-y divide-line">{group.processed.map((entry) => <JobEntry key={entry.job.id} entry={entry} />)}</ul>}
              </Panel>
            ))}

            <div className="grid items-start gap-6 lg:grid-cols-2">
              <Panel>
                <PanelHeader title="Notification delivery" subtitle="What the backend recorded when it sent this brief" />
                {delivery.error && !delivery.data ? <ErrorState error={delivery.error} onRetry={delivery.reload} compact />
                  : !delivery.data ? <LoadingBlock rows={2} />
                  : <DeliveryStatus view={delivery.data} maxAttempts={channels.data?.[0]?.maxAttempts} />}
              </Panel>
              <Panel>
                <PanelHeader title="SonarQube evidence" subtitle={repository ? 'Processed jobs in this repository' : 'Processed jobs in this shift'} />
                <SonarSummary processed={processed} />
              </Panel>
            </div>

            <div className="grid items-start gap-6 lg:grid-cols-2">
              <Panel>
                <PanelHeader title="Unresolved" subtitle="Revisions that did not end healthy or repaired" />
                {data.unresolved.length === 0 ? <EmptyState title="Nothing unresolved">Every selected revision ended healthy or repaired.</EmptyState> : (
                  <ul className="divide-y divide-line">
                    {data.unresolved.map(({ job, outcome }) => (
                      <li key={`${job.id}-${outcome}`} className="flex items-center gap-3 px-5 py-3 text-[13px]">
                        <Link to={`/repairs/${job.id}`} className="font-mono text-[12px] text-ink hover:text-gold">{job.repository}#{job.number}</Link>
                        <span className="truncate text-ink-3">{job.title}</span>
                        <span className="ml-auto shrink-0 text-xs text-ink-2">{humanize(outcome)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
              <Panel>
                <PanelHeader title="Recovery" subtitle="Recorded interruptions and recoveries during the shift" />
                <RecoveryList events={data.recovery} scope="shift" />
              </Panel>
            </div>
          </div>
        )}
    </div>
  );
}
