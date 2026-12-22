import { AlertTriangle, Lock, Play, RefreshCw } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { api } from '../api/client.ts';
import { SHIFT_LIMITS, type AuthorizedPullRequest, type Repository, type ShiftConfig, type ShiftView } from '../api/types.ts';
import { useResource } from '../hooks/useResource.ts';
import { authorizedPullRequests, REJECTION_LABELS, revisionCandidates, type AuthorizationMode, type RevisionCandidate } from '../lib/authorization.ts';
import { duration, relative, shortSha } from '../lib/format.ts';
import { explain } from '../lib/messages.ts';
import { Dialog } from './Dialog.tsx';
import { Badge, Button, Field, Input, JobStatusBadge, LoadingBlock, Mono, cx } from './ui.tsx';

type NumericKey = keyof typeof SHIFT_LIMITS;
const FIELDS: { key: NumericKey; label: string; hint: (value: number) => string; seconds?: boolean }[] = [
  { key: 'durationSeconds', label: 'Shift duration (s)', hint: (value) => `Deadline ${duration(value * 1000)} after start`, seconds: true },
  { key: 'discoverySeconds', label: 'Discovery interval (s)', hint: (value) => `Poll GitHub every ${duration(value * 1000)}`, seconds: true },
  { key: 'jobTimeoutSeconds', label: 'Job timeout (s)', hint: (value) => `Each job may run ${duration(value * 1000)}`, seconds: true },
  { key: 'maxJobs', label: 'Max jobs', hint: () => 'Pull request revisions selected this shift' },
  { key: 'maxRetries', label: 'Max retries', hint: () => 'Retries per interrupted job' },
  { key: 'maxModelRequests', label: 'Model request budget', hint: () => 'Hard ceiling across all specialists' },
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
    <label className={cx('flex items-start gap-2.5 rounded-md border px-3 py-2 text-[13px] transition-colors',
      blocked ? 'cursor-not-allowed border-line opacity-60' : 'cursor-pointer',
      checked ? 'border-gold-line bg-gold-soft/50' : !blocked && 'border-line hover:border-line-strong')}>
      <input type="checkbox" className="mt-0.5 accent-[#D6BC87]" checked={checked} disabled={blocked !== null} onChange={onToggle}
        aria-label={`Authorize ${job.repository}#${job.number} at head ${shortSha(job.headSha)}`} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <Mono className="shrink-0 text-ink">#{job.number}</Mono>
          <span className="truncate text-ink-2" title={job.title}>{job.title}</span>
          <span className="ml-auto shrink-0"><JobStatusBadge status={job.status} /></span>
        </span>
        <span className="mt-0.5 block break-words font-mono text-2xs text-ink-3">
          <span title={`Base ${job.baseSha}`}>base {shortSha(job.baseSha)}</span> → <span title={`Head ${job.headSha}`}>head {shortSha(job.headSha)}</span>
          <span className="text-ink-4"> · {job.repository} · recorded {relative(job.updatedAt)}</span>
        </span>
        {blocked && <span className="mt-0.5 block text-2xs text-bad">Cannot be authorized: {REJECTION_LABELS[blocked] ?? blocked}.</span>}
      </span>
    </label>
  );
}

function RevisionAuthorization({ repositories, mode, onMode, chosen, onToggle, candidates, loading, error, onRefresh, refreshing, refreshNote }: {
  repositories: string[]; mode: AuthorizationMode; onMode: (mode: AuthorizationMode) => void;
  chosen: ReadonlySet<string>; onToggle: (key: string) => void;
  candidates: RevisionCandidate[]; loading: boolean; error: unknown;
  onRefresh: () => void; refreshing: boolean; refreshNote: string | null;
}) {
  const count = candidates.filter((candidate) => candidate.blocked === null && chosen.has(candidate.key)).length;
  return (
    // min-w-0: fieldsets default to min-content width, which lets long revision rows overflow the dialog.
    <fieldset className="min-w-0">
      <legend className="mb-2 flex w-full items-center justify-between gap-2 text-xs font-medium text-ink-2">
        <span>Pull request authorization</span>
        {mode === 'pinned' && repositories.length > 0 && (
          <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} busy={refreshing} onClick={onRefresh}
            title="Read open pull requests from GitHub for the selected repositories. Runs no job and makes no model call.">Refresh from GitHub</Button>
        )}
      </legend>
      <div className="mb-2.5 flex rounded-md border border-line p-0.5" role="radiogroup" aria-label="Authorization mode">
        {([['pinned', 'Exact revisions'], ['unpinned', 'Any current revision']] as const).map(([value, label]) => (
          <button key={value} type="button" role="radio" aria-checked={mode === value} onClick={() => onMode(value)}
            className={cx('h-7 flex-1 rounded px-2.5 text-xs transition-colors', mode === value ? 'bg-raised text-ink' : 'text-ink-3 hover:text-ink-2')}>
            {label}
          </button>
        ))}
      </div>
      {mode === 'unpinned' ? (
        <p className="flex gap-2 rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-xs leading-relaxed text-ink-2" role="note">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-bad" />
          No revision pin is sent. The scheduler may repair any same-repository pull request it discovers during the shift, including commits pushed after you start it.
        </p>
      ) : repositories.length === 0 ? (
        <p className="text-xs text-ink-3">Select a repository to list its pull request revisions.</p>
      ) : loading ? (
        <LoadingBlock rows={2} label="Loading pull request revisions" />
      ) : error ? (
        <p className="text-xs text-bad" role="alert">Pull request revisions could not be loaded: {explain(error)} Exact authorization needs them.</p>
      ) : (
        <div className="space-y-1.5">
          {refreshNote && <p className="text-xs text-ink-2" role="status">{refreshNote}</p>}
          {candidates.length === 0 && <p className="text-xs text-ink-3">The queue has no current pull request revisions for the selected repositories. Refresh from GitHub to discover them.</p>}
          {candidates.map((candidate) => (
            <RevisionRow key={candidate.key} candidate={candidate} checked={chosen.has(candidate.key)} onToggle={() => onToggle(candidate.key)} />
          ))}
          <p className="flex gap-2 pt-1 text-2xs leading-relaxed text-ink-3">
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

export function StartShiftDialog({ repositories, onClose, onStarted }: {
  repositories: Repository[]; onClose: () => void; onStarted: (view: ShiftView) => void;
}) {
  const [values, setValues] = useState(DEFAULTS);
  const [selected, setSelected] = useState<string[]>(() => repositories.filter((repo) => repo.enabled).map((repo) => repo.name));
  const [mode, setMode] = useState<AuthorizationMode>('pinned');
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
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

  async function submit() {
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

  return (
    <Dialog
      title="Start a maintenance shift"
      subtitle="The scheduler discovers pull requests, runs the repair workflow on authorized revisions and publishes a morning brief."
      onClose={onClose}
      busy={busy}
      footer={<>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" icon={<Play className="size-3.5" />} busy={busy} disabled={pinnedUnavailable || refreshing} onClick={submit}>Start shift</Button>
      </>}
    >
      <form onSubmit={(event) => { event.preventDefault(); if (!pinnedUnavailable) void submit(); }} noValidate className="space-y-5">
        <fieldset>
          <legend className="mb-2 text-xs font-medium text-ink-2">Repositories</legend>
          {repositories.length === 0 ? (
            <p className="text-xs text-ink-3">Register a repository first. Shifts can only cover registered repositories.</p>
          ) : (
            <div className="space-y-1.5">
              {repositories.map((repo) => (
                <label key={repo.id} className={cx('flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-[13px] transition-colors',
                  selected.includes(repo.name) ? 'border-gold-line bg-gold-soft/50' : 'border-line hover:border-line-strong')}>
                  <input type="checkbox" className="accent-[#D6BC87]" checked={selected.includes(repo.name)} onChange={() => toggle(repo.name)} />
                  <span className="font-mono text-[12px] text-ink">{repo.name}</span>
                  {!repo.enabled && <Badge tone="muted" className="ml-auto">Paused</Badge>}
                </label>
              ))}
            </div>
          )}
          {repositories.some((repo) => !repo.enabled && selected.includes(repo.name)) && (
            <p className="mt-1.5 text-xs text-ink-2" role="note">Paused repositories are neither discovered nor run by the scheduler until you enable them.</p>
          )}
          {errors.repositories && <p className="mt-1.5 text-xs text-bad" role="alert">{errors.repositories}</p>}
        </fieldset>
        <RevisionAuthorization repositories={selected} mode={mode} onMode={setMode} chosen={chosen} onToggle={toggleRevision}
          candidates={candidates} loading={jobs.loading} error={jobs.data === undefined ? jobs.error : undefined}
          onRefresh={() => { void refresh(); }} refreshing={refreshing} refreshNote={refreshNote} />
        <div className="grid grid-cols-2 gap-4">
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
          <p className="text-xs text-ink-2" role="note">{pinned.length} revisions are authorized but Max jobs is {maxJobs}, so at most {maxJobs} will run.</p>
        )}
        <div className="flex gap-2.5 rounded-md border border-gold-line bg-gold-soft px-3 py-2.5 text-xs leading-relaxed text-ink-2">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-gold" />
          This starts real work: Tirion specialists run against authorized revisions and consume model requests up to the budget.
          Shifts never publish, merge or apply patches.
        </div>
        {failure && <p className="text-xs text-bad" role="alert">{failure}</p>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
