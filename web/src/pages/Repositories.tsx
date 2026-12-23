import { ChevronDown, FolderGit2, Pause, Play, Plus, RefreshCw } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client.ts';
import { POLICY_ID_PATTERN, REPOSITORY_PATTERN, type Job, type PolicyReadiness, type ReadinessCheck, type Repository } from '../api/types.ts';
import { AnimatedNumber, Badge, Button, EASE, EmptyState, ErrorState, Field, Input, KeyValue, Label, LoadingBlock, Mono, PageHeader, Panel, PanelHeader, cx } from '../components/ui.tsx';
import { useRepositories } from '../hooks/data.tsx';
import { useResource } from '../hooks/useResource.ts';
import { errorCode, explain } from '../lib/messages.ts';
import { SonarEvidencePanel, SonarProjectLine } from '../components/sonar.tsx';
import { ConnectRepository, OnboardingNotice } from '../components/ConnectRepository.tsx';
import type { OnboardingResult } from '../api/types.ts';
import { shortSha } from '../lib/format.ts';

export function validateRegistration(repository: string, policyId: string) {
  const errors: { repository?: string; policyId?: string } = {};
  if (!repository.trim()) errors.repository = 'Enter a GitHub repository.';
  else if (!REPOSITORY_PATTERN.test(repository.trim())) errors.repository = 'Use owner/repository, for example acme/stockroom.';
  if (!policyId.trim()) errors.policyId = 'Enter a policy alias.';
  else if (!POLICY_ID_PATTERN.test(policyId.trim())) errors.policyId = 'Aliases use 1–64 letters, digits, dashes or underscores. Paths are not accepted.';
  return errors;
}

const POLICY_FIELDS = new Set(['policy_not_found', 'invalid_external_policy', 'invalid_model_limits', 'invalid_test_timeout',
  'authorization_must_name_git_root', 'unauthorized_repository', 'git_command_failed', 'invalid_commit']);
const REPOSITORY_FIELDS = new Set(['invalid_github_repository', 'repository_already_registered', 'github_origin_mismatch', 'unsupported_github_origin',
  'github_http_404', 'github_repository_identity_mismatch']);

function ManualRegisterForm({ onRegistered }: { onRegistered: (repository: Repository) => void }) {
  const [repository, setRepository] = useState('');
  const [policyId, setPolicyId] = useState('');
  const [errors, setErrors] = useState<{ repository?: string; policyId?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const id = useId();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const local = validateRegistration(repository, policyId);
    setErrors(local);
    if (local.repository || local.policyId) return;
    setBusy(true);
    try {
      const registered = await api.registerRepository(repository.trim(), policyId.trim());
      setRepository('');
      setPolicyId('');
      onRegistered(registered);
    } catch (error) {
      const code = errorCode(error) ?? '';
      const message = explain(error);
      setErrors(POLICY_FIELDS.has(code) ? { policyId: message } : REPOSITORY_FIELDS.has(code) ? { repository: message } : { form: message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <PanelHeader title="Register a repository" subtitle="Authorization comes from an operator-approved policy on the server, referenced by alias." />
      <form onSubmit={submit} noValidate className="space-y-4 p-5">
        <Field label="GitHub repository" htmlFor={`${id}-repo`} error={errors.repository} hint="owner/repository">
          <Input id={`${id}-repo`} value={repository} invalid={!!errors.repository} placeholder="acme/stockroom" autoComplete="off" spellCheck={false}
            className="font-mono" onChange={(event) => { setRepository(event.target.value); setErrors((current) => ({ ...current, repository: undefined, form: undefined })); }} />
        </Field>
        <Field label="Policy alias" htmlFor={`${id}-policy`} error={errors.policyId}
          hint={<>An alias defined in the server's <Mono>TYWIN_API_POLICIES</Mono> registry. The API does not list aliases.</>}>
          <Input id={`${id}-policy`} value={policyId} invalid={!!errors.policyId} placeholder="stockroom" autoComplete="off" spellCheck={false}
            className="font-mono" onChange={(event) => { setPolicyId(event.target.value); setErrors((current) => ({ ...current, policyId: undefined, form: undefined })); }} />
        </Field>
        {errors.form && <p className="text-xs text-bad" role="alert">{errors.form}</p>}
        <Button type="submit" variant="primary" icon={<Plus className="size-3.5" />} busy={busy} className="w-full">Register repository</Button>
      </form>
    </Panel>
  );
}

const CHECK_LABEL: Record<ReadinessCheck, string> = {
  policy: 'Policy file valid', checkout: 'Local checkout available', origin: 'GitHub origin', tests: 'Test scripts committed', lockfile: 'Lockfile committed',
};

function PolicyCard({ policy, selected, onSelect }: { policy: PolicyReadiness; selected: boolean; onSelect: () => void }) {
  const selectable = policy.ready && !policy.registered;
  return (
    <li>
      <label className={cx('block rounded-md border px-3 py-2.5 text-xs transition-colors', selectable ? 'cursor-pointer' : 'cursor-default',
        selected ? 'border-gold-line bg-gold-soft/50' : 'border-line', selectable && !selected && 'hover:border-line-strong')}>
        <span className="flex items-center gap-2">
          <input type="radio" name="policy" className="accent-[#D6BC87]" checked={selected} disabled={!selectable} onChange={onSelect}
            aria-label={`Policy ${policy.policyId}`} />
          <Mono className="text-ink">{policy.policyId}</Mono>
          <span className="ml-auto">
            {policy.registered ? <Badge tone={policy.registered.enabled ? 'ok' : 'muted'}>{policy.registered.enabled ? 'Registered' : 'Registered · paused'}</Badge>
              : policy.ready ? <Badge tone="ok" dot>Ready</Badge> : <Badge tone="bad" dot>Not ready</Badge>}
          </span>
        </span>
        {policy.repository && <span className="mt-1 block font-mono text-2xs text-ink-2">{policy.repository}</span>}
        {policy.policy && <span className="mt-0.5 block truncate font-mono text-2xs text-ink-4" title={policy.policy.checkout}>{policy.policy.checkout}</span>}
        <ul className="mt-2 space-y-0.5" aria-label={`Readiness of ${policy.policyId}`}>
          {policy.checks.map((check) => (
            <li key={check.check} className={cx('text-2xs', check.ok ? 'text-ink-3' : 'text-bad')}>
              {check.ok ? '✓' : '✕'} {CHECK_LABEL[check.check]}{check.code ? ` · ${explain(new ApiError(422, check.code))}` : ''}
            </li>
          ))}
        </ul>
        {policy.policy && (
          <span className="mt-1.5 block text-2xs text-ink-4">
            Tests {policy.policy.tests.join(', ')} · edits {policy.policy.editable.join(', ')}
            {policy.policy.model ? ` · ${policy.policy.model.attemptsPerRole}×${policy.policy.model.requestsPerAttempt} model requests per role` : ''}
          </span>
        )}
      </label>
    </li>
  );
}

function RegisterForm({ onRegistered }: { onRegistered: (repository: Repository) => void }) {
  const policies = useResource('policies', api.policies);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (policies.error instanceof ApiError && policies.error.code === 'not_found') return <ManualRegisterForm onRegistered={onRegistered} />;
  const chosen = policies.data?.find((item) => item.policyId === selected);

  async function submit() {
    if (!chosen?.repository) return;
    setBusy(true);
    setFailure(null);
    try {
      const registered = await api.registerRepository(chosen.repository, chosen.policyId);
      setSelected(null);
      policies.reload();
      onRegistered(registered);
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <PanelHeader title="Operator-approved policies" info="Policy files the operator listed in TYWIN_API_POLICIES. Their local checkout, GitHub origin, editable paths and tests are fixed on the server."
        actions={<Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} busy={policies.refreshing} onClick={policies.reload}>Recheck</Button>} />
      <div className="space-y-3 p-5">
        {policies.error && !policies.data ? <ErrorState error={policies.error} onRetry={policies.reload} compact />
          : !policies.data ? <LoadingBlock rows={3} label="Loading approved policies" />
          : policies.data.length === 0 ? (
            <p className="text-xs leading-relaxed text-ink-3">No policies are approved on this server. Connect a repository above, or add an alias to the JSON file named by <Mono>TYWIN_API_POLICIES</Mono> and restart the API.</p>
          ) : (
            <ul className="space-y-2" role="radiogroup" aria-label="Approved policies">
              {policies.data.map((policy) => <PolicyCard key={policy.policyId} policy={policy} selected={selected === policy.policyId} onSelect={() => setSelected(policy.policyId)} />)}
            </ul>
          )}
        {failure && <p className="text-xs text-bad" role="alert">{failure}</p>}
        <Button variant="primary" icon={<Plus className="size-3.5" />} busy={busy} disabled={!chosen?.repository} onClick={() => { void submit(); }} className="w-full">
          {chosen?.repository ? `Add ${chosen.repository}` : 'Select a ready policy'}
        </Button>
        <p className="text-2xs leading-relaxed text-ink-4">Registers the repository and reads its open PRs. Nothing runs until you start a shift.</p>
      </div>
    </Panel>
  );
}

/** Evidence recorded by the most recent run in this repository. Never inferred from configuration alone. */
function LatestSonarEvidence({ jobs }: { jobs: Job[] | undefined }) {
  const latest = jobs?.filter((job) => job.runId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const detail = useResource(latest ? `job:${latest.id}` : null, () => api.job(latest!.id));
  if (!jobs) return <p className="text-xs text-ink-3">Loading runs…</p>;
  if (!latest) return <p className="text-xs text-ink-3">No run has recorded SonarQube evidence yet.</p>;
  if (detail.error && !detail.data) return <p className="text-xs text-ink-3">The latest run's report could not be loaded.</p>;
  if (!detail.data) return <p className="text-xs text-ink-3">Loading the latest run…</p>;
  const sonar = detail.data.report?.sonar;
  return (
    <div className="-mx-5 -my-4">
      <p className="px-5 pt-4 text-2xs text-ink-4">
        From <Link to={`/repairs/${latest.id}`} className="font-mono text-ink-3 hover:text-gold">PR #{latest.number} · {shortSha(latest.headSha)}</Link>
        {!detail.data.report && ' · no report yet'}
      </p>
      {detail.data.report ? <SonarEvidencePanel verification={sonar} compact />
        : <p className="px-5 py-3 text-xs text-ink-3">The latest run has not written its report, so no evidence is shown.</p>}
    </div>
  );
}

function Count({ value, label, tone }: { value: number | string; label: string; tone?: string }) {
  return (
    <div className="min-w-[64px]">
      <div className={cx('tabular text-[15px] font-semibold leading-none', tone ?? 'text-ink')}><AnimatedNumber value={value} /></div>
      <div className="mt-1 text-2xs text-ink-4">{label}</div>
    </div>
  );
}

function RepositoryCard({ repository, jobs, onChanged, onDiscovered }: {
  repository: Repository; jobs: Job[] | undefined; onChanged: () => void; onDiscovered: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const { policy } = repository;
  const current = jobs?.filter((job) => job.current) ?? [];
  const pending = current.filter((job) => job.status === 'queued' || job.status === 'running').length;
  const processed = current.length - pending;
  const validated = current.filter((job) => job.status === 'repaired').length;
  const [owner, name] = repository.name.split('/');

  async function toggle() {
    setBusy(true);
    setFailure(null);
    try { await api.setRepositoryEnabled(repository.id, !repository.enabled); onChanged(); }
    catch (error) { setFailure(explain(error)); }
    finally { setBusy(false); }
  }

  async function discover() {
    setDiscovering(true);
    setFailure(null);
    setDiscovered(null);
    try {
      const result = await api.discoverRepository(repository.id);
      setDiscovered(`GitHub reports ${result.open} open pull request${result.open === 1 ? '' : 's'}; ${result.jobs.length} current revision${result.jobs.length === 1 ? '' : 's'} in the queue.`);
      onDiscovered();
    } catch (error) { setFailure(explain(error)); }
    finally { setDiscovering(false); }
  }

  return (
    <Panel as="article" id={`repository-${repository.id}`} aria-label={repository.name} className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className={cx('grid size-9 shrink-0 place-items-center rounded-lg border', repository.enabled ? 'border-ok/20 bg-ok-soft text-ok' : 'border-white/[0.06] bg-raised text-ink-4')}>
            <FolderGit2 className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Mono className="truncate text-[13px] text-ink"><span className="text-ink-3">{owner}/</span>{name}</Mono>
              <Badge tone={repository.enabled ? 'ok' : 'muted'} dot>{repository.enabled ? 'Monitoring' : 'Paused'}</Badge>
            </div>
            <Link to={`/pull-requests?repository=${encodeURIComponent(repository.name)}`} className="mt-0.5 inline-block text-2xs text-ink-3 hover:text-gold">
              {jobs ? `${current.length} current PR revision${current.length === 1 ? '' : 's'}` : 'Pull requests'}
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <Count value={jobs ? pending : '—'} label="Pending" />
          <Count value={jobs ? processed : '—'} label="Processed" />
          <Count value={jobs ? validated : '—'} label="Validated" tone="text-gold" />
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" busy={discovering} disabled={!repository.enabled || busy} onClick={discover} icon={<RefreshCw className="size-3.5" />}
            title="Read open pull requests from GitHub now. Runs no job and makes no model call.">
            Discover PRs
          </Button>
          <Button size="sm" variant="ghost" busy={busy} disabled={discovering} onClick={toggle} icon={repository.enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}>
            {repository.enabled ? 'Pause' : 'Enable'}
          </Button>
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)} icon={<ChevronDown className={cx('size-3.5 transition-transform', open && 'rotate-180')} />}>
            Details
          </Button>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden">
            <div className="grid gap-5 border-t border-white/[0.05] bg-canvas/40 px-4 py-4 md:grid-cols-2">
              <div>
                <Label>Policy</Label>
                <div className="mt-2.5">
                  <KeyValue items={[
                    ['Local checkout', <Mono className="text-ink-2">{policy.repository}</Mono>],
                    ['Test scripts', <Mono className="text-ink-2">{policy.tests.join(', ') || '—'}</Mono>],
                    ['Install', policy.install ? 'npm ci before tests' : 'No install step'],
                    ['Network', policy.loopback ? 'Loopback allowed during tests' : 'No network during tests'],
                    ['Test timeout', policy.testTimeoutSeconds ? `${policy.testTimeoutSeconds}s` : 'Default'],
                    ...(policy.sonar ? [['SonarQube', <SonarProjectLine project={policy.sonar} />] as [string, React.ReactNode]] : []),
                    ['GitHub ID', <Mono>{repository.id}</Mono>],
                  ]} />
                </div>
              </div>
              <div>
                <Label>Editable paths</Label>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {policy.editable.map((path) => <Badge key={path} tone="neutral" className="font-mono">{path}</Badge>)}
                </div>
                {policy.model && (
                  <>
                    <div className="mt-4"><Label>Model limits</Label></div>
                    <div className="mt-2 text-xs text-ink-2">
                      {policy.model.attemptsPerRole} attempts per role · {policy.model.requestsPerAttempt} requests per attempt · {policy.model.timeoutSeconds}s timeout
                    </div>
                  </>
                )}
              </div>
              {policy.sonar && (
                <div className="md:col-span-2">
                  <Label>Latest SonarQube evidence</Label>
                  <div className="mt-2.5"><LatestSonarEvidence jobs={jobs} /></div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {discovered && <p className="border-t border-white/[0.05] px-4 py-2 text-xs text-ok" role="status">{discovered}</p>}
      {failure && <p className="border-t border-white/[0.05] px-4 py-2 text-xs text-bad" role="alert">{failure}</p>}
    </Panel>
  );
}

/** The operator-approved policy workflow for existing local checkouts, kept one click away. */
function AdvancedRegistration({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-xs text-ink-3 transition-colors hover:text-ink">
        <ChevronDown className={cx('size-3.5 transition-transform', !open && '-rotate-90')} /> Advanced: operator-approved policies
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden pt-2">
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Repositories() {
  const repositories = useRepositories();
  const jobs = useResource('jobs:all', () => api.jobs(), { intervalMs: 15_000 });
  const [notice, setNotice] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<{ ok: boolean; text: string } | null>(null);
  const [onboarded, setOnboarded] = useState<OnboardingResult | null>(null);
  const list = repositories.data ?? [];

  function connected(result: OnboardingResult) {
    setNotice(`Registered ${result.repository.name}.`);
    setDiscovery(null);
    setOnboarded(result);
    repositories.reload();
    jobs.reload();
  }

  async function registered(repository: Repository) {
    setOnboarded(null);
    setNotice(`Registered ${repository.name}.`);
    setDiscovery({ ok: true, text: 'Discovering open pull requests…' });
    repositories.reload();
    try {
      const result = await api.discoverRepository(repository.id);
      setDiscovery({ ok: true, text: `GitHub reports ${result.open} open pull request${result.open === 1 ? '' : 's'}; ${result.jobs.length} current revision${result.jobs.length === 1 ? '' : 's'} queued for review.` });
    } catch (error) {
      setDiscovery({ ok: false, text: `Automatic PR discovery failed: ${explain(error)} Use Discover PRs to retry.` });
    }
    jobs.reload();
  }

  return (
    <div>
      <PageHeader title="Repositories" actions={list.length > 0 && <span className="text-xs text-ink-3"><span className="tabular text-ink">{list.filter((repo) => repo.enabled).length}</span> monitoring · <span className="tabular text-ink">{list.length}</span> registered</span>} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="space-y-2.5">
          {notice && (
            <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl border border-ok/20 bg-ok-soft px-4 py-2.5 text-xs" role="status">
              <p className="text-ok">{notice}</p>
              {discovery && <p className={cx('mt-1', discovery.ok ? 'text-ink-2' : 'text-bad')}>{discovery.text}</p>}
              {onboarded && <OnboardingNotice result={onboarded} />}
            </motion.div>
          )}
          {repositories.error && !repositories.data ? <Panel><ErrorState error={repositories.error} onRetry={repositories.reload} /></Panel>
            : repositories.loading ? <Panel><LoadingBlock rows={4} label="Loading repositories" /></Panel>
            : list.length === 0 ? (
              <Panel><EmptyState icon={<FolderGit2 className="size-4" />} title="No repositories registered">
                Connect a GitHub repository to let shifts discover and repair its pull requests.
              </EmptyState></Panel>
            ) : list.map((repository) => (
              <RepositoryCard key={repository.id} repository={repository} jobs={jobs.data?.filter((job) => job.repositoryId === repository.id)}
                onChanged={repositories.reload} onDiscovered={jobs.reload} />
            ))}
        </div>
        <div className="space-y-4 lg:sticky lg:top-20">
          <ConnectRepository onRegistered={connected} repositories={repositories.data} />
          <AdvancedRegistration>
            <RegisterForm onRegistered={(repository) => { void registered(repository); }} />
          </AdvancedRegistration>
        </div>
      </div>
    </div>
  );
}
