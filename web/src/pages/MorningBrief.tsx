import { ArrowRight, ChevronRight, Download, FileText, Printer, Sunrise } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, briefPath } from '../api/client.ts';
import type { MorningBrief as Brief, SonarVerification, TestResult } from '../api/types.ts';
import { DeliveryStatus } from '../components/notifications.tsx';
import { BASELINE_LABEL, SonarLine } from '../components/sonar.tsx';
import { TimingBar } from '../components/charts.tsx';
import { RecoveryList } from '../components/RecoveryList.tsx';
import { roleIdentity } from '../components/roles.tsx';
import { Badge, Button, Disclosure, EASE, EmptyState, ErrorState, JobStatusBadge, Label, LoadingBlock, Meter, Mono, PageHeader, Panel, PanelHeader, Select, cx } from '../components/ui.tsx';
import { useRepositories, useShifts } from '../hooks/data.tsx';
import { useResource } from '../hooks/useResource.ts';
import { dateTime, duration, humanize, plural, relative, shortId } from '../lib/format.ts';
import { ApiError } from '../api/client.ts';

type Processed = Brief['repositories'][number]['processed'][number];

/** Revisions the shift was not authorized to repair: not selected, or a fork head that is never run. Not failures. */
const NOT_SELECTED: ReadonlySet<string> = new Set(['pr_not_authorized', 'untrusted_pr_head']);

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
  const [open, setOpen] = useState(Boolean(entry.diff));
  const before = entry.baseline.reduce((sum, test) => sum + test.failed, 0);
  const after = entry.validation.reduce((sum, test) => sum + test.failed, 0);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-hover print:hover:bg-transparent">
        <ChevronRight className={cx('size-3.5 text-ink-4 transition-transform', open && 'rotate-90')} aria-hidden />
        <span className="flex min-w-0 items-center gap-2">
          <Mono className="shrink-0 text-ink-4">#{job.number}</Mono>
          <span className="truncate text-[13px] font-medium text-ink">{job.title}</span>
          <JobStatusBadge status={job.status} />
          {!job.current && <Badge tone="muted">Historical</Badge>}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs">
          <span className={entry.baseline.length ? (before ? 'text-bad' : 'text-ok') : 'text-ink-4'}>{entry.baseline.length ? `${before} failing` : '—'}</span>
          <ArrowRight className="size-3 text-ink-4" />
          <span className={entry.validation.length ? (after ? 'text-bad' : 'text-ok') : 'text-ink-4'}>{entry.validation.length ? `${after} failing` : 'not run'}</span>
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden">
            <div className="grid gap-4 px-5 pb-4 pl-12 md:grid-cols-[200px_1fr]">
              <div className="space-y-1 text-xs text-ink-3">
                <div>{humanize(entry.outcome ?? (entry.settled ? null : 'unresolved'))}</div>
                <div>{entry.attempts} attempt{entry.attempts === 1 ? '' : 's'}{entry.baseline[0] ? ` · ${entry.baseline[0].total} tests` : ''}</div>
                <div className="text-2xs text-ink-4" title={`Before: ${testsLine(entry.baseline)} · After: ${testsLine(entry.validation)}`}>{testsLine(entry.baseline)}</div>
              </div>
              <div className="min-w-0 space-y-1.5">
                {entry.findings.length === 0 ? <p className="text-xs text-ink-3">No specialist handoffs.</p> : entry.findings.map((finding) => (
                  <p key={finding.role} className="text-xs leading-relaxed text-ink-2">
                    <span className={roleIdentity(finding.role).text}>{roleIdentity(finding.role).label}:</span> {findingSummary(finding.output)}
                  </p>
                ))}
                {entrySonar(entry) && <div className="pt-1"><SonarLine verification={entrySonar(entry)} /></div>}
                <Link to={`/repairs/${job.id}`} className="inline-flex items-center gap-1 text-xs text-gold hover:text-gold-bright" data-no-print>
                  {entry.diff ? 'Review verified, unapplied repair' : 'Open run evidence'} <ArrowRight className="size-3" />
                </Link>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

function Figure({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: string }) {
  return (
    <div className="bg-surface px-5 py-4">
      <div className="text-2xs uppercase tracking-[0.08em] text-ink-4">{label}</div>
      <div className={cx('tabular mt-1.5 text-[22px] font-semibold leading-none tracking-[-0.02em] text-ink', tone)}>{value}</div>
      {hint && <div className="mt-1.5 text-2xs text-ink-4">{hint}</div>}
    </div>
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
  const healthy = processed.filter((entry) => entry.outcome === 'already_passing' || entry.job.status === 'healthy').length;
  const eliminated = processed.filter((entry) => entry.diff).reduce((sum, entry) => {
    const before = entry.baseline.reduce((total, test) => total + test.failed, 0);
    const after = entry.validation.reduce((total, test) => total + test.failed, 0);
    return sum + Math.max(0, before - after);
  }, 0);
  const outOfScope = data?.unresolved.filter((item) => NOT_SELECTED.has(item.outcome)) ?? [];
  const remaining = data?.unresolved.filter((item) => !NOT_SELECTED.has(item.outcome)) ?? [];
  const discovered = data?.repositories.reduce((sum, group) => sum + group.discovered.length, 0) ?? 0;
  const wall = data?.endedAt ? Date.parse(data.endedAt) - Date.parse(data.startedAt) : null;
  const lead = data ? [
    `Tywin ${data.endedAt ? 'ran' : 'has been running'} for ${wall !== null ? duration(wall) : duration(data.timing.executionMs + data.timing.idleMs)} across ${plural(data.repositories.length, 'repository', 'repositories')}`,
    ` and processed ${plural(processed.length, 'pull request revision')}.`,
    repairs ? ` It verified ${plural(repairs, 'repair')}, eliminating ${plural(eliminated, 'failing test')}.` : ' It produced no verified repair.',
    healthy ? ` ${plural(healthy, 'revision')} already passed.` : '',
    remaining.length ? ` ${plural(remaining.length, 'revision')} still ${remaining.length === 1 ? 'needs' : 'need'} follow-up.` : ' Nothing is left unresolved.',
    outOfScope.length ? ` ${plural(outOfScope.length, 'revision')} ${outOfScope.length === 1 ? 'was' : 'were'} not selected for repair.` : '',
  ].join('') : '';

  return (
    <div>
      <PageHeader title="Morning Brief"
        description="What a shift discovered, repaired with evidence, left for a human, and recovered"
        actions={shiftId && data && <div className="flex gap-2" data-no-print>
          <Button size="md" icon={<Printer className="size-3.5" />} onClick={() => window.print()}>Print</Button>
          <a href={briefPath(shiftId, { repository: repository || undefined, format: 'md' })} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-[13px] text-ink hover:border-line-strong"><FileText className="size-3.5" /> Markdown</a>
          <a href={briefPath(shiftId, { repository: repository || undefined, download: true })} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-[13px] text-ink hover:border-line-strong"><Download className="size-3.5" /> JSON</a>
        </div>} />

      <div className="mb-5 flex flex-wrap items-center gap-3" data-no-print>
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
          <article className="space-y-5">
            <Panel>
              <header className="px-6 pt-6 pb-5">
                <div className="text-2xs uppercase tracking-[0.14em] text-gold">Morning brief</div>
                <h2 className="mt-2 text-[26px] font-semibold tracking-[-0.025em] text-ink">{new Date(data.startedAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
                <p className="mt-1.5 text-[13px] text-ink-3">
                  {dateTime(data.startedAt)} to {data.endedAt ? dateTime(data.endedAt) : 'still running'} · ended: {humanize(data.reason ?? 'running')}
                  {data.endedAt && ` · ${relative(data.endedAt)}`} · <Mono className="text-ink-4">{data.shiftId}</Mono>
                </p>
                <p className="mt-4 max-w-3xl text-[15px] leading-relaxed text-ink-2">{lead}</p>
              </header>
              <div className="grid grid-cols-2 gap-px border-y border-line bg-line md:grid-cols-4 xl:grid-cols-7">
                <Figure label="Duration" value={wall !== null ? duration(wall) : '—'} hint={shift ? `${duration(shift.persisted.config.durationSeconds * 1000)} window` : undefined} />
                <Figure label="Repositories" value={data.repositories.length} hint={`${discovered} PR revisions seen`} />
                <Figure label="Jobs processed" value={processed.length} />
                <Figure label="Verified repairs" value={repairs} tone="text-gold" hint="Unapplied patches" />
                <Figure label="Healthy" value={healthy} tone={healthy ? 'text-ok' : undefined} hint="Already passing" />
                <Figure label="Failures eliminated" value={eliminated} tone={eliminated ? 'text-ok' : undefined} hint="Failing tests fixed" />
                <Figure label="Remaining work" value={remaining.length} tone={remaining.length ? 'text-gold' : undefined} hint={outOfScope.length ? `${outOfScope.length} not selected` : 'Need follow-up'} />
              </div>
              <div className="grid gap-6 px-6 py-5 md:grid-cols-2">
                <div>
                  <Label>Time accounting</Label>
                  <div className="mt-3"><TimingBar executionMs={data.timing.executionMs} idleMs={data.timing.idleMs} downtimeMs={data.timing.downtimeMs} /></div>
                  <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs" aria-label="Duration evidence">
                    <dt className="text-ink-3">Wall clock</dt>
                    <dd className="tabular text-ink-2">{data.endedAt ? duration(Date.parse(data.endedAt) - Date.parse(data.startedAt)) : 'Not ended'}</dd>
                    <dt className="text-ink-3">Scheduler runtime</dt>
                    <dd className="tabular text-ink-2">{duration(data.timing.executionMs + data.timing.idleMs)} <span className="text-ink-4">(execution + monitoring)</span></dd>
                    <dt className="text-ink-3">Configured window</dt>
                    <dd className="tabular text-ink-2">{shift ? duration(shift.persisted.config.durationSeconds * 1000) : '—'}</dd>
                  </dl>
                  <p className="mt-2 text-2xs text-ink-4">Persisted by the scheduler. Downtime is time between the last recorded heartbeat and a resume.</p>
                </div>
                <div>
                  <Label>Model usage</Label>
                  <p className="mt-3 text-[13px] text-ink-2">
                    <span className="tabular text-ink">{data.modelRequests.observed}</span> observed · <span className="tabular text-ink">{data.modelRequests.budgetCharged}</span> of {data.modelRequests.ceiling} charged
                    {data.modelRequests.attemptsWithoutCount > 0 && ` · ${data.modelRequests.attemptsWithoutCount} attempt(s) without a count`}
                  </p>
                  <div className="mt-3"><Meter value={data.modelRequests.budgetCharged} max={Math.max(1, data.modelRequests.ceiling)} label="Model request budget charged" /></div>
                  <p className="mt-2 text-2xs text-ink-4">Total execution {duration(data.timing.executionMs)} · {data.recovery.length} recovery event{data.recovery.length === 1 ? '' : 's'}</p>
                </div>
              </div>
            </Panel>

            {data.repositories.map((group) => (
              <Panel key={group.repository}>
                <PanelHeader title={<Mono className="text-[13px]">{group.repository}</Mono>}
                  subtitle={`${group.discovered.length} revision(s) discovered · ${group.processed.length} job(s) selected`} />
                {group.processed.length > 0 && <div className="border-t border-line" />}
                {group.processed.length === 0 ? <p className="px-5 py-4 text-xs text-ink-3">No jobs were selected for this repository.</p>
                  : <ul className="divide-y divide-line">{group.processed.map((entry) => <JobEntry key={entry.job.id} entry={entry} />)}</ul>}
              </Panel>
            ))}

            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
              <Panel>
                <PanelHeader title="Notification delivery" info="What the backend recorded when it sent this brief to Discord or another configured destination." />
                {delivery.error && !delivery.data ? <ErrorState error={delivery.error} onRetry={delivery.reload} compact />
                  : !delivery.data ? <LoadingBlock rows={2} />
                  : <DeliveryStatus view={delivery.data} maxAttempts={channels.data?.[0]?.maxAttempts} />}
              </Panel>
              {processed.some((entry) => entrySonar(entry)) && (
                <Panel>
                  <PanelHeader title="SonarQube evidence" subtitle={repository ? 'Processed jobs in this repository' : 'Processed jobs in this shift'} />
                  <SonarSummary processed={processed} />
                </Panel>
              )}
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
              <Panel>
                <PanelHeader title="Unresolved" info="Selected revisions that did not end healthy or repaired. Revisions the shift was not authorized to repair are listed separately and are not failures." />
                {remaining.length === 0 && outOfScope.length === 0 ? <EmptyState title="Nothing unresolved">Every selected revision ended healthy or repaired.</EmptyState> : (
                  <>
                    {remaining.length === 0 ? <p className="px-5 py-3 text-xs text-ink-3">Nothing unresolved inside this shift's scope.</p> : (
                      <ul className="divide-y divide-line">
                        {remaining.map(({ job, outcome }) => (
                          <li key={`${job.id}-${outcome}`} className="flex items-center gap-3 px-5 py-3 text-[13px]">
                            <Link to={`/repairs/${job.id}`} className="font-mono text-[12px] text-ink hover:text-gold">{job.repository}#{job.number}</Link>
                            <span className="truncate text-ink-3">{job.title}</span>
                            <span className="ml-auto shrink-0 text-xs text-ink-2">{humanize(outcome)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {outOfScope.length > 0 && (
                      <div className="border-t border-line px-5 py-3">
                        <Disclosure summary={`Not selected for repair (${outOfScope.length})`}>
                          <p className="mb-2 pl-5 text-2xs text-ink-4">Expected: the shift was not authorized to repair these revisions, so they were not run. This is not a failure.</p>
                          <ul className="space-y-1 pl-5">
                            {outOfScope.map(({ job, outcome }) => (
                              <li key={job.id} className="flex items-center gap-3 text-xs">
                                <Link to={`/repairs/${job.id}`} className="font-mono text-ink-2 hover:text-gold">{job.repository}#{job.number}</Link>
                                <span className="truncate text-ink-4">{job.title}</span>
                                {outcome === 'untrusted_pr_head' && <span className="ml-auto shrink-0 text-2xs text-ink-4">Fork PR, never run</span>}
                              </li>
                            ))}
                          </ul>
                        </Disclosure>
                      </div>
                    )}
                  </>
                )}
              </Panel>
              <Panel>
                <PanelHeader title="Recovery" info="Recorded interruptions and recoveries during the shift." />
                <RecoveryList events={data.recovery} scope="shift" />
              </Panel>
            </div>
          </article>
        )}
    </div>
  );
}
