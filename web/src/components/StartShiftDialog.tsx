import { AlertTriangle, CalendarClock, Check, Eye, GitPullRequest, Lock, Play, RefreshCw, ShieldCheck } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import { SHIFT_LIMITS, type AuthorizedPullRequest, type Repository, type ShiftConfig, type ShiftView } from '../api/types.ts';
import { useResource } from '../hooks/useResource.ts';
import { authorizedPullRequests, REJECTION_LABELS, revisionCandidates, type AuthorizationMode, type RevisionCandidate } from '../lib/authorization.ts';
import { duration, relative, shortSha } from '../lib/format.ts';
import { explain } from '../lib/messages.ts';
import { Dialog } from './Dialog.tsx';
import { Badge, Button, EASE, Field, Input, JobStatusBadge, LoadingBlock, Mono, cx } from './ui.tsx';
import { TimerDisplay, TimerIcon, TimerRoot } from './vendor/timer.tsx';
import { clock } from './ShiftPanel.tsx';

type NumericKey = keyof typeof SHIFT_LIMITS;
const FIELDS: { key: NumericKey; label: string; hint: (value: number) => string; seconds?: boolean }[] = [
  { key: 'durationSeconds', label: 'Shift duration (s)', hint: (value) => duration(value * 1000), seconds: true },
  { key: 'maxModelRequests', label: 'Model request budget', hint: () => 'Hard ceiling, all specialists' },
  { key: 'maxJobs', label: 'Max jobs', hint: () => 'Revisions run this shift' },
  { key: 'discoverySeconds', label: 'Discovery interval (s)', hint: (value) => `Poll every ${duration(value * 1000)}`, seconds: true },
  { key: 'jobTimeoutSeconds', label: 'Job timeout (s)', hint: (value) => `Per job ${duration(value * 1000)}`, seconds: true },
  { key: 'maxRetries', label: 'Max retries', hint: () => 'Per interrupted job' },
];

const DEFAULTS: Record<NumericKey, string> = {
  durationSeconds: '3600', discoverySeconds: '300', jobTimeoutSeconds: '900', maxJobs: '3', maxRetries: '1', maxModelRequests: '12',
};

export type ShiftAuthorization = { mode: 'pinned'; pullRequests: AuthorizedPullRequest[] } | { mode: 'unpinned' };

/**
 * Validates the form against the backend limits. With `pinned` authorization the config carries the exact
 * `authorizedPullRequests` list (possibly empty, which is monitoring-only); `unpinned` omits the field.
 */
export function validateShiftForm(values: Record<NumericKey, string>, repositories: string[], authorization?: ShiftAuthorization) {
  const errors: Partial<Record<NumericKey | 'repositories', string>> = {};
  if (repositories.length === 0) errors.repositories = 'Select at least one registered repository.';
  if (repositories.length > 100) errors.repositories = 'A shift can cover at most 100 repositories.';
  const config: Partial<ShiftConfig> = { repositories };
  for (const { key } of FIELDS) {
    const [min, max] = SHIFT_LIMITS[key];
    const raw = values[key].trim();
    const value = Number(raw);
    if (raw === '' || !Number.isSafeInteger(value)) errors[key] = 'Enter a whole number.';
    else if (value < min || value > max) errors[key] = `Allowed range is ${min}–${max.toLocaleString('en-US')}.`;
    else config[key] = value;
  }
  if (authorization?.mode === 'pinned') {
    // The API rejects entries outside the shift's repositories, so drop any left over from a deselected repository.
    config.authorizedPullRequests = authorization.pullRequests.filter((entry) => repositories.includes(entry.repository));
  }
  return Object.keys(errors).length ? { ok: false as const, errors } : { ok: true as const, config: config as ShiftConfig };
}

function RevisionRow({ candidate, checked, onToggle }: { candidate: RevisionCandidate; checked: boolean; onToggle: () => void }) {
  const { job, blocked } = candidate;
  return (
    <label className={cx('group flex items-start gap-2.5 rounded-lg border px-3 py-2 text-[13px] transition-colors',
      blocked ? 'cursor-not-allowed border-transparent opacity-55' : 'cursor-pointer',
      checked ? 'border-gold-line bg-gold-soft/60' : !blocked && 'border-white/[0.05] hover:border-white/[0.1] hover:bg-white/[0.02]')}>
      <input type="checkbox" className="mt-0.5 accent-[#D5BC86]" checked={checked} disabled={blocked !== null} onChange={onToggle}
        aria-label={`Authorize ${job.repository}#${job.number} at head ${shortSha(job.headSha)}`} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <Mono className="shrink-0 text-ink">#{job.number}</Mono>
          <span className="truncate text-ink-2" title={job.title}>{job.title}</span>
          <span className="ml-auto shrink-0"><JobStatusBadge status={job.status} /></span>
        </span>
        <span className="mt-0.5 block break-words font-mono text-2xs text-ink-4">
          <span title={`Base ${job.baseSha}`}>{shortSha(job.baseSha)}</span> → <span title={`Head ${job.headSha}`}>{shortSha(job.headSha)}</span>
          <span> · recorded {relative(job.updatedAt)}</span>
        </span>
        {blocked && <span className="mt-0.5 block text-2xs text-ink-3">Cannot be authorized: {REJECTION_LABELS[blocked] ?? blocked}.</span>}
      </span>
    </label>
  );
}

function Step({ number, title, aside, children, done }: { number: number; title: string; aside?: ReactNode; children: ReactNode; done?: boolean }) {
  return (
    <section className="relative pl-9">
      <span aria-hidden className="absolute top-7 bottom-0 left-[11px] w-px bg-white/[0.06]" />
      <span aria-hidden className={cx('absolute top-0 left-0 grid size-6 place-items-center rounded-full border text-2xs font-semibold transition-colors',
        done ? 'border-gold-line bg-gold-soft text-gold' : 'border-white/[0.1] bg-raised text-ink-3')}>
        {done ? <Check className="size-3" /> : number}
      </span>
      <div className="mb-2.5 flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-[13px] font-medium text-ink">{title}</h3>
        {aside}
      </div>
      <div className="pb-5">{children}</div>
    </section>
  );
}

function RevisionAuthorization({ repositories, mode, onMode, chosen, onToggle, onSelectAll, candidates, loading, error, onRefresh, refreshing, refreshNote, acknowledged, onAcknowledge }: {
  repositories: string[]; mode: AuthorizationMode; onMode: (mode: AuthorizationMode) => void;
  chosen: ReadonlySet<string>; onToggle: (key: string) => void; onSelectAll: (keys: string[], select: boolean) => void;
  candidates: RevisionCandidate[]; loading: boolean; error: unknown;
  onRefresh: () => void; refreshing: boolean; refreshNote: string | null;
  acknowledged: boolean; onAcknowledge: (value: boolean) => void;
}) {
  const count = candidates.filter((candidate) => candidate.blocked === null && chosen.has(candidate.key)).length;
  const groups = repositories.map((name) => ({ name, items: candidates.filter((candidate) => candidate.job.repository === name) }));
  return (
    // min-w-0: fieldsets default to min-content width, which lets long revision rows overflow the dialog.
    <fieldset className="min-w-0">
      <legend className="sr-only">Pull request authorization</legend>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex rounded-lg border border-white/[0.06] bg-canvas p-0.5" role="radiogroup" aria-label="Authorization mode">
          {([['pinned', 'Exact revisions'], ['unpinned', 'Any current revision']] as const).map(([value, label]) => (
            <button key={value} type="button" role="radio" aria-checked={mode === value} onClick={() => onMode(value)}
              className={cx('h-7 rounded-md px-2.5 text-xs transition-colors', mode === value ? 'bg-raised text-ink' : 'text-ink-3 hover:text-ink-2')}>
              {label}
            </button>
          ))}
        </div>
        {mode === 'pinned' && repositories.length > 0 && (
          <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} busy={refreshing} onClick={onRefresh}
            title="Read open pull requests from GitHub for the selected repositories. Runs no job and makes no model call.">Refresh from GitHub</Button>
        )}
      </div>
      {mode === 'unpinned' ? (
        <div className="space-y-2">
          <p className="flex gap-2 rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs leading-relaxed text-ink-2" role="note">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-bad" />
            No revision pin is sent. The scheduler may repair any same-repository pull request it discovers during the shift, including commits pushed after you start it.
          </p>
          <label className="flex items-center gap-2 text-xs text-ink-2">
            <input type="checkbox" className="accent-[#D5BC86]" checked={acknowledged} onChange={(event) => onAcknowledge(event.target.checked)} />
            I authorize every current and future same-repository revision for this shift
          </label>
        </div>
      ) : repositories.length === 0 ? (
        <p className="text-xs text-ink-3">Select a repository to list its pull request revisions.</p>
      ) : loading ? (
        <LoadingBlock rows={2} label="Loading pull request revisions" />
      ) : error ? (
        <p className="text-xs text-bad" role="alert">Pull request revisions could not be loaded: {explain(error)} Exact authorization needs them.</p>
      ) : (
        <div className="space-y-3">
          {refreshNote && <p className="text-xs text-ink-2" role="status">{refreshNote}</p>}
          {candidates.length === 0 && <p className="text-xs text-ink-3">The queue has no current pull request revisions for the selected repositories. Refresh from GitHub to discover them.</p>}
          {groups.filter((group) => group.items.length > 0).map((group) => {
            const eligible = group.items.filter((item) => item.blocked === null).map((item) => item.key);
            const all = eligible.length > 0 && eligible.every((key) => chosen.has(key));
            const picked = eligible.filter((key) => chosen.has(key)).length;
            return (
              <div key={group.name}>
                <div className="mb-1.5 flex items-center gap-2">
                  <Mono className="text-ink-2">{group.name}</Mono>
                  <span className="text-2xs text-ink-4">{picked}/{eligible.length} eligible selected</span>
                  {eligible.length > 0 && (
                    <button type="button" onClick={() => onSelectAll(eligible, !all)} className="ml-auto text-2xs text-gold hover:text-gold-bright"
                      aria-label={`${all ? 'Clear' : 'Select all'} eligible revisions in ${group.name}`}>
                      {all ? 'Clear' : 'Select all eligible'}
                    </button>
                  )}
                </div>
                <div className="space-y-1">
                  {group.items.map((candidate) => (
                    <RevisionRow key={candidate.key} candidate={candidate} checked={chosen.has(candidate.key)} onToggle={() => onToggle(candidate.key)} />
                  ))}
                </div>
              </div>
            );
          })}
          <p className="flex gap-2 text-2xs leading-relaxed text-ink-4">
            <Lock className="mt-px size-3 shrink-0" />
            {count === 0
              ? 'Monitoring only: no pull request is authorized, so the shift discovers and records revisions but repairs none.'
              : `${count} revision${count === 1 ? '' : 's'} authorized by full base and head SHA. If a head or base moves, the scheduler records pr_revision_changed and does not run it.`}
            {' '}Revisions come from the last queue reconciliation, not a fresh GitHub read.
          </p>
        </div>
      )}
    </fieldset>
  );
}

/** AI Schedule-inspired view of the shift window: start, discovery polls and the deadline, with the Cult UI Timer. */
function WindowPreview({ seconds, discovery }: { seconds: number; discovery: number }) {
  const valid = Number.isFinite(seconds) && seconds > 0;
  const polls = valid && Number.isFinite(discovery) && discovery > 0 ? Math.min(48, Math.floor(seconds / discovery)) : 0;
  const end = valid ? new Date(Date.now() + seconds * 1000) : null;
  return (
    <div className="rounded-lg border border-white/[0.06] bg-canvas px-3 py-3">
      <div className="flex items-center justify-between">
        <TimerRoot variant="ghost" size="md" className="h-auto gap-1.5 px-0 py-0 text-ink" aria-label={`Shift window ${valid ? duration(seconds * 1000) : 'invalid'}`}>
          <TimerIcon size="md" className="text-gold" icon={CalendarClock} />
          <TimerDisplay size="md" time={valid ? clock(seconds * 1000) : '--:--:--'} className="text-[15px] font-semibold" />
        </TimerRoot>
        <span className="text-2xs text-ink-4">{end ? `ends ≈ ${end.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })}` : ''}</span>
      </div>
      <div className="relative mt-3 h-6" aria-hidden>
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-white/[0.05]" />
        <motion.div className="absolute top-1/2 left-0 h-1.5 -translate-y-1/2 rounded-full bg-gradient-to-r from-gold/80 to-gold/40"
          initial={false} animate={{ width: valid ? '100%' : '0%' }} transition={{ duration: 0.5, ease: EASE }} />
        {Array.from({ length: polls }, (_, index) => (
          <span key={index} className="absolute top-1/2 h-3 w-px -translate-y-1/2 bg-canvas/80" style={{ left: `${((index + 1) * discovery / seconds) * 100}%` }} />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-2xs text-ink-4"><span>Start</span><span>{polls ? `${polls} discovery polls` : ''}</span><span>Deadline</span></div>
    </div>
  );
}

export function StartShiftDialog({ repositories, onClose, onStarted }: {
  repositories: Repository[]; onClose: () => void; onStarted: (view: ShiftView) => void;
}) {
  const [values, setValues] = useState(DEFAULTS);
  const [selected, setSelected] = useState<string[]>(() => repositories.filter((repo) => repo.enabled).map((repo) => repo.name));
  const [mode, setMode] = useState<AuthorizationMode>('pinned');
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const [acknowledged, setAcknowledged] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<NumericKey | 'repositories', string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = useId();
  const jobs = useResource('start-shift:jobs', () => api.jobs());
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  async function refresh() {
    setRefreshing(true);
    setRefreshNote(null);
    const failures: string[] = [];
    for (const repo of repositories.filter((item) => selected.includes(item.name))) {
      try { await api.discoverRepository(repo.id); }
      catch (error) { failures.push(`${repo.name}: ${explain(error)}`); }
    }
    jobs.reload();
    setRefreshNote(failures.length ? `Discovery failed for ${failures.join(' ')}` : 'Revisions refreshed from GitHub.');
    setRefreshing(false);
  }
  const candidates = useMemo(() => revisionCandidates(jobs.data ?? [], selected), [jobs.data, selected]);
  const pinned = authorizedPullRequests(candidates, chosen);
  const maxJobs = Number(values.maxJobs);
  // Exact authorization is only meaningful with the revision list in hand.
  const pinnedUnavailable = mode === 'pinned' && selected.length > 0 && (jobs.data === undefined);
  const monitoringOnly = mode === 'pinned' && pinned.length === 0;
  // An empty selection never silently becomes a repair shift; monitoring-only and unpinned shifts need explicit consent.
  const needsConsent = monitoringOnly || mode === 'unpinned';
  const blocked = pinnedUnavailable || refreshing || (needsConsent && !acknowledged);
  const startLabel = monitoringOnly ? 'Start monitoring-only shift' : 'Start shift';

  async function submit() {
    if (blocked) return;
    setFailure(null);
    const result = validateShiftForm(values, selected, mode === 'pinned' ? { mode, pullRequests: pinned } : { mode });
    if (!result.ok) { setErrors(result.errors); return; }
    setErrors({});
    setBusy(true);
    try {
      onStarted(await api.startShift(result.config));
    } catch (error) {
      setFailure(explain(error));
      setBusy(false);
    }
  }

  const toggle = (name: string) => setSelected((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name]);
  const toggleRevision = (key: string) => setChosen((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const selectAll = (keys: string[], select: boolean) => setChosen((current) => {
    const next = new Set(current);
    for (const key of keys) if (select) next.add(key); else next.delete(key);
    return next;
  });
  const changeMode = (next: AuthorizationMode) => { setMode(next); setAcknowledged(false); };

  return (
    <Dialog
      title="Start a maintenance shift"
      size="lg"
      subtitle={<span className="flex items-center gap-2">
        <Badge tone={monitoringOnly ? 'muted' : mode === 'unpinned' ? 'bad' : 'gold'}>
          <GitPullRequest className="size-3" />{mode === 'unpinned' ? 'Any current revision' : monitoringOnly ? 'Monitoring only' : `${pinned.length} revision${pinned.length === 1 ? '' : 's'} selected`}
        </Badge>
        <span>{selected.length} repositor{selected.length === 1 ? 'y' : 'ies'}</span>
      </span>}
      onClose={onClose}
      busy={busy}
      footer={<>
        <span className="mr-auto hidden items-center gap-1.5 text-2xs text-ink-4 sm:flex"><ShieldCheck className="size-3.5" /> Shifts never publish, merge or apply patches.</span>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant={monitoringOnly ? 'secondary' : 'primary'} icon={monitoringOnly ? <Eye className="size-3.5" /> : <Play className="size-3.5" />} busy={busy} disabled={blocked} onClick={submit}>{startLabel}</Button>
      </>}
    >
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }} noValidate className="pt-1">
        <Step number={1} title="Repositories" done={selected.length > 0}>
          <fieldset>
            <legend className="sr-only">Repositories</legend>
            {repositories.length === 0 ? (
              <p className="text-xs text-ink-3">Register a repository first. Shifts can only cover registered repositories.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {repositories.map((repo) => (
                  <label key={repo.id} className={cx('flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[13px] transition-colors',
                    selected.includes(repo.name) ? 'border-gold-line bg-gold-soft/60' : 'border-white/[0.06] hover:border-white/[0.12]')}>
                    <input type="checkbox" className="accent-[#D5BC86]" checked={selected.includes(repo.name)} onChange={() => toggle(repo.name)} />
                    <span className="font-mono text-[12px] text-ink">{repo.name}</span>
                    {!repo.enabled && <Badge tone="muted">Paused</Badge>}
                  </label>
                ))}
              </div>
            )}
            {repositories.some((repo) => !repo.enabled && selected.includes(repo.name)) && (
              <p className="mt-1.5 text-xs text-ink-2" role="note">Paused repositories are neither discovered nor run by the scheduler until you enable them.</p>
            )}
            {errors.repositories && <p className="mt-1.5 text-xs text-bad" role="alert">{errors.repositories}</p>}
          </fieldset>
        </Step>

        <Step number={2} title="Pull request revisions" done={mode === 'pinned' ? pinned.length > 0 : acknowledged}>
          <RevisionAuthorization repositories={selected} mode={mode} onMode={changeMode} chosen={chosen} onToggle={toggleRevision} onSelectAll={selectAll}
            candidates={candidates} loading={jobs.loading} error={jobs.data === undefined ? jobs.error : undefined}
            onRefresh={() => { void refresh(); }} refreshing={refreshing} refreshNote={refreshNote}
            acknowledged={acknowledged} onAcknowledge={setAcknowledged} />
        </Step>

        <Step number={3} title="Window and limits" done>
          <WindowPreview seconds={Number(values.durationSeconds)} discovery={Number(values.discoverySeconds)} />
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {FIELDS.map(({ key, label, hint }) => {
              const value = Number(values[key]);
              return (
                <Field key={key} label={label} htmlFor={`${base}-${key}`} error={errors[key]} hint={Number.isFinite(value) ? hint(value) : undefined}>
                  <Input id={`${base}-${key}`} inputMode="numeric" value={values[key]} invalid={!!errors[key]}
                    onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} className="font-mono" />
                </Field>
              );
            })}
          </div>
          {mode === 'pinned' && Number.isSafeInteger(maxJobs) && pinned.length > maxJobs && (
            <p className="mt-2 text-xs text-ink-2" role="note">{pinned.length} revisions are authorized but Max jobs is {maxJobs}, so at most {maxJobs} will run.</p>
          )}
        </Step>

        <Step number={4} title="Review and authorize" done={!blocked}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={monitoringOnly ? 'monitor' : mode} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18, ease: EASE }}>
              {monitoringOnly ? (
                <div className="space-y-2">
                  <p className="flex gap-2 rounded-lg border border-white/[0.07] bg-raised px-3 py-2.5 text-xs leading-relaxed text-ink-2" role="note">
                    <Eye className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
                    No revision is selected. This shift only discovers and records pull requests until its deadline. It runs no tests, makes no model calls and repairs nothing.
                  </p>
                  <label className="flex items-center gap-2 text-xs text-ink-2">
                    <input type="checkbox" className="accent-[#D5BC86]" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
                    Start a monitoring-only shift
                  </label>
                </div>
              ) : (
                <div className="flex gap-2.5 rounded-lg border border-gold-line bg-gold-soft px-3 py-2.5 text-xs leading-relaxed text-ink-2">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-gold" />
                  <span>This starts real work: Tirion specialists run against authorized revisions and consume up to <span className="tabular text-ink">{values.maxModelRequests}</span> model requests.
                    Shifts never publish, merge or apply patches.</span>
                </div>
              )}
            </motion.div>
          </AnimatePresence>
          {failure && <p className="mt-2 text-xs text-bad" role="alert">{failure}</p>}
        </Step>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
