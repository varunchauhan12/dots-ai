/**
 * Frontend-guided onboarding: GitHub identifier → server-side inspection of committed configuration →
 * operator review of a conservative policy → explicit approval → registration and PR discovery.
 * The browser sends only a repository identifier and the reviewed choices, never a path or a command.
 */
import { AlertTriangle, ArrowRight, Ban, Check, GitBranch, PackageCheck, Search, ShieldCheck, Sparkles } from 'lucide-react';
import { motion } from 'motion/react';
import { useId, useState } from 'react';
import { api } from '../api/client.ts';
import type { OnboardingApproval, OnboardingProposal, OnboardingResult, OnboardingStatus, Repository } from '../api/types.ts';
import { Link } from 'react-router';
import { useResource } from '../hooks/useResource.ts';
import { shortSha } from '../lib/format.ts';
import { explain } from '../lib/messages.ts';
import { ApiError } from '../api/client.ts';
import { Dialog } from './Dialog.tsx';
import { Badge, Button, Disclosure, ErrorState, Field, Input, KeyValue, Label, LoadingBlock, Mono, Panel, PanelHeader, cx } from './ui.tsx';

/** Mirrors src/onboarding.ts parseRepositoryInput for immediate feedback; the server re-validates. */
export function validateRepositoryInput(value: string): string | null {
  const input = value.trim();
  if (!input) return 'Enter a GitHub repository.';
  if (/^git@/i.test(input) || /^ssh:/i.test(input)) return 'Use the https://github.com/owner/repository form; SSH is not supported.';
  if (input.includes('@')) return 'Remove credentials from the URL. The server uses its own GitHub token.';
  if (/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(input)) return null;
  let url: URL;
  try { url = new URL(input); } catch { return 'Enter owner/repository or https://github.com/owner/repository.'; }
  if (url.protocol !== 'https:') return 'Only https:// GitHub URLs are supported.';
  if (url.hostname !== 'github.com' || url.port) return 'Only repositories on github.com are supported.';
  if (url.search || url.hash || !/^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*?(?:\.git)?\/?$/.test(url.pathname)) return 'Use the repository root URL, for example https://github.com/acme/stockroom.';
  return null;
}

type Limits = NonNullable<OnboardingStatus['limits']>;

export const STOCKROOM_URL = 'https://github.com/varunchauhan12/stockroom';
const STOCKROOM = 'varunchauhan12/stockroom';
/** The two public demonstration repositories, each connected through the same real inspection and approval. */
const DEMOS = [
  { name: STOCKROOM, url: STOCKROOM_URL, label: 'Stockroom', summary: 'Public demo app · 6 PRs, 5 break its tests',
    title: 'Inventory app with six PRs, five of which break its tests. Its tests start a local server, so loopback is pre-selected in the review.' },
  { name: 'varunchauhan12/dispatch', url: 'https://github.com/varunchauhan12/dispatch', label: 'Dispatch', summary: 'Public demo app · 5 PRs, 3 break its tests',
    title: 'Task tracker with five PRs, three of which break its tests. Its tests run in-process and need no network.' },
] as const;
/** Demo repositories whose committed tests are known to start a local server. Pre-selected only; the operator still approves. */
const NEEDS_LOOPBACK = new Set<string>([STOCKROOM]);

export type FailureCategory = 'input' | 'connection' | 'access' | 'project' | 'registered' | 'other';
const PROJECT_CODES = new Set(['package_json_missing', 'package_json_invalid', 'package_json_not_at_root', 'unsupported_package_manager', 'lockfile_missing',
  'unsupported_lockfile_version', 'unsupported_dependency_source', 'test_script_missing', 'unsupported_test_runner', 'vitest_not_locked', 'no_editable_sources',
  'unsupported_git_entry', 'unsupported_tree_size', 'unsafe_tracked_path']);
const CATEGORY_TITLE: Record<FailureCategory, string> = {
  input: 'Repository address not accepted', connection: 'Could not reach GitHub or the Tywin API', access: 'GitHub access problem',
  project: 'Unsupported project structure', registered: 'Already connected', other: 'Onboarding failed',
};

/** Groups an onboarding error code and gives the operator one concrete next step. */
export function classifyOnboardingError(code: string): { category: FailureCategory; title: string; resolution: string } {
  const category: FailureCategory = ['invalid_repository_input', 'unsupported_repository_url', 'repository_url_has_credentials', 'unsupported_repository_host', 'invalid_github_repository'].includes(code) ? 'input'
    : ['repository_clone_failed', 'repository_fetch_failed', 'network_error', 'backend_unreachable', 'backend_timeout', 'revision_unavailable', 'managed_checkout_conflict'].includes(code) || /^github_http_5\d\d$/.test(code) ? 'connection'
    : ['repository_not_found_or_private', 'repository_not_accessible', 'github_http_401', 'github_http_403', 'github_http_429', 'github_repository_identity_mismatch'].includes(code) ? 'access'
    : code === 'repository_already_registered' ? 'registered'
    : PROJECT_CODES.has(code) ? 'project' : 'other';
  const resolution: Record<string, string> = {
    repository_not_found_or_private: 'Check the spelling. For a private repository, restart Tywin with a read-only GH_TOKEN that can read it (see the judge guide).',
    repository_not_accessible: 'Grant the API token read access to this repository (Contents and Metadata: read-only), then restart Tywin.',
    github_http_401: 'The API token is invalid or expired. Create a new read-only token and restart Tywin with it.',
    github_http_403: 'GitHub refused or rate-limited the request. Wait for the hourly limit to reset or restart Tywin with a read-only GH_TOKEN.',
    github_http_429: 'Wait for GitHub\'s rate limit to reset, or restart Tywin with a read-only GH_TOKEN.',
    repository_clone_failed: 'Check the internet connection and that git can reach github.com, then inspect again. A partial download is not kept.',
    repository_fetch_failed: 'Check the internet connection, then inspect again.',
    managed_checkout_conflict: 'Another checkout uses this name in the managed directory. Move it away, then inspect again.',
    backend_unreachable: 'Restart Tywin with `npm run stack` and reload this page.',
    backend_timeout: 'The download took too long. Inspect again; a completed download is reused.',
    network_error: 'Restart Tywin with `npm run stack` and reload this page.',
    repository_already_registered: 'Open its entry below, or go to Mission Control to start a shift.',
    package_json_not_at_root: 'Choose a repository whose root has package.json, package-lock.json and the Vitest test script.',
    unsupported_package_manager: 'Commit an npm package-lock.json (`npm install --package-lock-only`) in the repository, or choose an npm project.',
    lockfile_missing: 'Commit package-lock.json in the repository (`npm install --package-lock-only`), then inspect again.',
    unsupported_lockfile_version: 'Regenerate package-lock.json with npm 7 or later and commit it.',
    unsupported_test_runner: 'Add a script such as "test": "vitest run" to package.json, or choose a Vitest project.',
    test_script_missing: 'Add a script such as "test": "vitest run" to package.json, or choose a Vitest project.',
    vitest_not_locked: 'Add vitest as a dev dependency and commit the updated package-lock.json.',
  };
  return { category, title: CATEGORY_TITLE[category], resolution: resolution[code]
    ?? (category === 'project' ? 'Tywin cannot run this project yet. See Supported projects above, or use a compatible repository.'
      : category === 'input' ? 'Use https://github.com/owner/repository or owner/repository.' : 'Try again. If it keeps failing, check the API log in the terminal running Tywin.') };
}

function FailurePanel({ code, existing }: { code: string; existing?: Repository }) {
  const { title, resolution, category } = classifyOnboardingError(code);
  return (
    <div className={cx('rounded-md border px-3 py-2.5 text-xs', category === 'registered' ? 'border-line bg-raised' : 'border-bad/30 bg-bad-soft')} role="alert" aria-label={title}>
      <p className={cx('font-medium', category === 'registered' ? 'text-ink' : 'text-bad')}>{title}</p>
      <p className="mt-1 text-ink-2">{explain(new ApiError(400, code))}</p>
      <p className="mt-1 text-ink-3"><span className="text-ink-2">What to do:</span> {resolution}</p>
      {existing && <a href={`#repository-${existing.id}`} className="mt-1.5 inline-flex items-center gap-1 text-gold hover:text-gold-bright">View {existing.name} <ArrowRight className="size-3" /></a>}
    </div>
  );
}

function Requirements() {
  return (
    <Disclosure summary={<span className="font-medium">Supported projects</span>} meta={<span className="text-2xs text-ink-4">Node.js · npm · Vitest · macOS</span>}>
      <ul className="space-y-1 pl-5 text-xs text-ink-3">
        <li>Public GitHub repository, or private with the API's read-only token.</li>
        <li><Mono>package.json</Mono> and <Mono>package-lock.json</Mono> (npm 7+) at the root.</li>
        <li>A root <Mono>test</Mono> script that runs Vitest once, such as <Mono>vitest run</Mono>.</li>
        <li>Public npm registry dependencies, cached locally before a run.</li>
        <li>JavaScript or TypeScript sources, e.g. <Mono>src/</Mono> or <Mono>packages/api/src/</Mono>.</li>
        <li>At most 2,000 files and 24 MB; no symlinks, submodules or tracked <Mono>.env</Mono>.</li>
      </ul>
      <p className="mt-1.5 pl-5 text-2xs text-ink-4">Not supported yet: Yarn, pnpm, Bun, Jest, Mocha, Playwright, and projects whose package.json is only in a subfolder.</p>
    </Disclosure>
  );
}

const GITHUB_MARK = 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z';

/**
 * Kokonut UI AI Connect, adapted: the same app-to-app tiles, connector and scope list, but for a read-only
 * repository inspection. Tywin uses the server's own GitHub token; this is not an OAuth grant.
 */
function ConnectionCard({ busy }: { busy: boolean }) {
  const scopes = [
    { label: 'Read the repository and its open PRs', denied: false },
    { label: 'Read committed project configuration', denied: false },
    { label: 'Run repository code during onboarding', denied: true },
    { label: 'Push, publish or merge', denied: true },
  ];
  return (
    <div className="rounded-xl border border-white/[0.06] bg-canvas px-4 py-4">
      <div className="flex items-center justify-center gap-3" aria-hidden>
        <span className="grid size-10 place-items-center rounded-xl border border-gold-line bg-gold-soft">
          <svg viewBox="0 0 32 32" className="size-5"><path d="M9 10.5h14M16 10.5v12" stroke="#D5BC86" strokeWidth="2.6" strokeLinecap="round" /></svg>
        </span>
        <span className="relative h-px w-16 overflow-hidden bg-white/[0.08]">
          <motion.span className="absolute inset-y-0 w-6 bg-gradient-to-r from-transparent via-gold to-transparent"
            initial={{ left: '-30%' }} animate={busy ? { left: ['-30%', '110%'] } : { left: '-30%' }}
            transition={busy ? { duration: 1.1, repeat: Infinity, ease: 'linear' } : { duration: 0 }} />
        </span>
        <span className="grid size-10 place-items-center rounded-xl border border-white/[0.08] bg-raised text-ink">
          <svg viewBox="0 0 16 16" className="size-5" fill="currentColor"><path d={GITHUB_MARK} /></svg>
        </span>
      </div>
      <p className="mt-3 text-center text-[13px] text-ink">{busy ? 'Cloning and inspecting…' : 'Read-only repository inspection'}</p>
      <ul className="mt-3 space-y-1.5 text-xs">
        {scopes.map((scope) => (
          <li key={scope.label} className={cx('flex items-center gap-2', scope.denied ? 'text-ink-4' : 'text-ink-2')}>
            <span className="flex size-4 shrink-0 items-center justify-center">{scope.denied ? <Ban className="size-3.5" /> : <Check className="size-3.5 text-ok" />}</span>
            <span className={cx(scope.denied && 'line-through decoration-white/20')}>{scope.label}</span>
            {scope.denied && <span className="ml-auto shrink-0 text-2xs">Never</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NumberField({ label, value, onChange, range, id }: { label: string; value: number; onChange: (value: number) => void; range: readonly [number, number]; id: string }) {
  return (
    <Field label={label} htmlFor={id} hint={`${range[0]}–${range[1]}`}>
      <Input id={id} type="number" min={range[0]} max={range[1]} value={value} className="font-mono"
        onChange={(event) => onChange(Math.min(range[1], Math.max(range[0], Number(event.target.value) || range[0])))} />
    </Field>
  );
}

function Review({ proposal, limits, onApproved, onCancel }: {
  proposal: OnboardingProposal; limits: Limits; onApproved: (result: OnboardingResult) => void; onCancel: () => void;
}) {
  const base = useId();
  const [choice, setChoice] = useState<Omit<OnboardingApproval, 'repository' | 'revision'>>({ ...proposal.suggested,
    loopback: proposal.suggested.loopback || NEEDS_LOOPBACK.has(proposal.repository) });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const blocked = proposal.problems.length > 0;
  const toggle = (key: 'editable' | 'tests', value: string) => setChoice((current) => ({ ...current,
    [key]: current[key].includes(value) ? current[key].filter((item) => item !== value) : [...current[key], value].sort((left, right) => left.localeCompare(right)) }));
  const valid = !blocked && choice.editable.length > 0 && choice.tests.length > 0;
  const maxRequests = choice.model.attemptsPerRole * choice.model.requestsPerAttempt * 3;

  async function approve() {
    setBusy(true);
    setFailure(null);
    try {
      onApproved(await api.approveRepository({ repository: proposal.repository, revision: proposal.revision, ...choice }));
    } catch (error) {
      setFailure(error instanceof ApiError ? error.code : 'internal_error');
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-5" aria-label="Suggested policy">
      <KeyValue items={[
        ['Repository', <Mono className="text-ink">{proposal.repository}</Mono>],
        ['Revision', <span className="flex items-center gap-1.5"><GitBranch className="size-3.5 text-ink-4" /><Mono title={proposal.revision}>{proposal.defaultBranch} @ {shortSha(proposal.revision)}</Mono></span>],
        ['Project', proposal.packageManager ? `npm · lockfile v${proposal.lockfileVersion ?? '—'}` : 'Not an npm project'],
        ['Dependencies', proposal.dependencies.total ? `${proposal.dependencies.cached} of ${proposal.dependencies.total} in the offline npm cache` : '—'],
        ['Managed checkout', <Mono className="text-ink-3" title={proposal.checkout}>{proposal.checkout}</Mono>],
      ]} />

      {blocked && (
        <div className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2.5 text-xs" role="alert" aria-label="Unsupported project structure">
          <p className="font-medium text-bad">Unsupported project structure: this repository cannot be connected yet</p>
          <ul className="mt-1.5 space-y-1.5 text-ink-2">{proposal.problems.map((code) => (
            <li key={code}>✕ {explain(new ApiError(422, code))}<span className="block pl-3 text-ink-3">What to do: {classifyOnboardingError(code).resolution}</span></li>
          ))}</ul>
        </div>
      )}
      {proposal.warnings.length > 0 && (
        <div className="rounded-md border border-gold-line bg-gold-soft px-3 py-2.5 text-xs text-ink-2" role="note">
          <p className="flex gap-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-gold" />{proposal.warnings.join(' ')}</p>
          {proposal.dependencies.missing > 0 && (
            <div className="mt-1.5" aria-label="Dependency prerequisite">
              <p className="flex items-center gap-1.5 font-medium text-ink"><PackageCheck className="size-3.5" /> Missing dependency prerequisite</p>
              <p className="mt-0.5">You can approve now. Before starting a shift, run this once in the terminal from the tywin-ai folder, with the same TYWIN_STATE_ROOT. Scripts are disabled and nothing from the repository runs. Then click Inspect again to confirm.</p>
              <Mono className="mt-1 block select-all text-ink">npm run prepare-dependencies -- {proposal.repository}</Mono>
            </div>
          )}
        </div>
      )}

      {!blocked && (
        <>
          <fieldset className="min-w-0">
            <legend className="mb-1.5 text-xs font-medium text-ink-2">Editable source folders</legend>
            <p className="mb-2 text-2xs text-ink-4">Specialists may only edit existing code files inside these folders. Tests, configuration, scripts and build files stay protected.</p>
            <div className="space-y-1">
              {proposal.editableCandidates.map((candidate) => (
                <label key={candidate.path} className="flex items-center gap-2 text-[13px]">
                  <input type="checkbox" className="accent-[#D6BC87]" checked={choice.editable.includes(candidate.path)} onChange={() => toggle('editable', candidate.path)} />
                  <Mono className="text-ink">{candidate.path}</Mono><span className="text-2xs text-ink-4">{candidate.files} file{candidate.files === 1 ? '' : 's'}</span>
                  {!candidate.conventional && <span className="text-2xs text-ink-4">· not a conventional source folder; select only if specialists should edit it</span>}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="mb-1.5 text-xs font-medium text-ink-2">Test scripts that prove a repair</legend>
            <div className="space-y-1">
              {proposal.testScripts.map((script) => (
                <label key={script.name} className={cx('flex items-start gap-2 text-[13px]', !script.supported && 'opacity-60')}>
                  <input type="checkbox" className="mt-0.5 accent-[#D6BC87]" disabled={!script.supported} checked={choice.tests.includes(script.name)} onChange={() => toggle('tests', script.name)} />
                  <span className="min-w-0"><Mono className="text-ink">npm run {script.name}</Mono>
                    <span className="block truncate font-mono text-2xs text-ink-4" title={script.command}>{script.command}</span>
                    {script.reason && <span className="block text-2xs text-ink-3">{script.reason}</span>}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-2 text-[13px]">
            <label className="flex items-center gap-2">
              <input type="checkbox" className="accent-[#D6BC87]" checked={choice.install} disabled={proposal.lockfileVersion === null}
                onChange={(event) => setChoice((current) => ({ ...current, install: event.target.checked }))} />
              Install locked dependencies offline before tests (<Mono>npm ci --offline --ignore-scripts</Mono>)
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="accent-[#D6BC87]" checked={choice.loopback} onChange={(event) => setChoice((current) => ({ ...current, loopback: event.target.checked }))} />
              Allow loopback network during tests (needed if tests start a local server)
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField id={`${base}-attempts`} label="Attempts per specialist" value={choice.model.attemptsPerRole} range={limits.attemptsPerRole}
              onChange={(value) => setChoice((current) => ({ ...current, model: { ...current.model, attemptsPerRole: value } }))} />
            <NumberField id={`${base}-requests`} label="Model requests per attempt" value={choice.model.requestsPerAttempt} range={limits.requestsPerAttempt}
              onChange={(value) => setChoice((current) => ({ ...current, model: { ...current.model, requestsPerAttempt: value } }))} />
            <NumberField id={`${base}-timeout`} label="Specialist timeout (s)" value={choice.model.timeoutSeconds} range={limits.timeoutSeconds}
              onChange={(value) => setChoice((current) => ({ ...current, model: { ...current.model, timeoutSeconds: value } }))} />
            <NumberField id={`${base}-tests`} label="Test timeout (s)" value={choice.testTimeoutSeconds} range={limits.testTimeoutSeconds}
              onChange={(value) => setChoice((current) => ({ ...current, testTimeoutSeconds: value }))} />
          </div>
          <p className="text-2xs text-ink-4">At most {maxRequests} model request{maxRequests === 1 ? '' : 's'} per PR revision (3 specialists). Each shift's request budget still applies on top.</p>
        </>
      )}

      {failure && <FailurePanel code={failure} />}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" icon={<ShieldCheck className="size-3.5" />} disabled={!valid} onClick={() => setConfirming(true)}>Review and approve</Button>
      </div>

      {confirming && (
        <Dialog title="Approve this repair policy?" onClose={() => setConfirming(false)} busy={busy}
          footer={<>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>Back</Button>
            <Button variant="primary" icon={<Check className="size-3.5" />} busy={busy} onClick={() => { void approve(); }}>Approve and register</Button>
          </>}>
          <div className="space-y-3 text-[13px] leading-relaxed text-ink-2">
            <p>Tywin will save this policy in its private state, register <Mono className="text-ink">{proposal.repository}</Mono> and read its open pull requests from GitHub.</p>
            <KeyValue items={[
              ['Editable', <Mono>{choice.editable.join(', ')}</Mono>],
              ['Tests', <Mono>{choice.tests.join(', ')}</Mono>],
              ['Install', choice.install ? 'Offline, scripts disabled' : 'No install step'],
              ['Network in tests', choice.loopback ? 'Loopback only' : 'None'],
              ['Model', `${choice.model.attemptsPerRole} × ${choice.model.requestsPerAttempt} requests per specialist, ${choice.model.timeoutSeconds}s`],
            ]} />
            <p className="text-xs text-ink-3">Nothing runs now. Repairs run only when you start a shift and authorize PR revisions. Every run is sandboxed, pinned to its exact commit and checked against these tests. Publishing and merging still need the separate operator approval.</p>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function ConnectRepository({ onRegistered, repositories }: { onRegistered: (result: OnboardingResult) => void; repositories?: Repository[] }) {
  const status = useResource('onboarding', api.onboardingStatus);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<OnboardingProposal | null>(null);
  const inputId = useId();

  if (status.error instanceof ApiError && status.error.code === 'not_found') return null;

  async function run(input: string) {
    const local = validateRepositoryInput(input);
    setError(local);
    setFailure(null);
    if (local) return;
    setBusy(true);
    setProposal(null);
    try { setProposal(await api.inspectRepository(input.trim())); }
    catch (caught) { setFailure(caught instanceof ApiError ? caught.code : 'internal_error'); }
    finally { setBusy(false); }
  }
  const inspect = (event: React.FormEvent) => { event.preventDefault(); void run(value); };
  const tryDemo = (url: string) => { setValue(url); void run(url); };
  const failedName = (() => { try { return validateRepositoryInput(value) ? null : value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '').toLowerCase(); } catch { return null; } })();
  const existing = failure === 'repository_already_registered' ? repositories?.find((repository) => repository.name === failedName) : undefined;

  return (
    <Panel>
      <PanelHeader title="Connect a GitHub repository" info="Tywin clones the repository into its managed directory, reads its committed configuration and suggests a policy for you to approve. No repository code runs." />
      <div className="space-y-3.5 px-4 pb-4">
        {status.error && !status.data ? <ErrorState error={status.error} onRetry={status.reload} compact />
          : !status.data ? <LoadingBlock rows={2} />
          : !status.data.enabled ? <p className="text-xs text-ink-3">Onboarding is disabled on this server. Use an operator-approved policy below.</p>
          : (
            <>
              <ConnectionCard busy={busy} />
              {!status.data.githubCredentials && (
                <p className="text-2xs leading-relaxed text-ink-4" role="note">No GitHub token on the API: only public repositories can be connected, at 60 GitHub requests per hour. Start the API with a read-only <Mono>GH_TOKEN</Mono> for private repositories.</p>
              )}
              {DEMOS.map((demo) => {
                const connected = repositories?.find((repository) => repository.name === demo.name);
                return (
                  <div key={demo.name} className="flex items-center gap-3 rounded-lg border border-gold-line/60 bg-gold-soft/50 px-3 py-2.5" aria-label="Demonstration repository">
                    <Sparkles className="size-4 shrink-0 text-gold" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-ink">Try {demo.label}</p>
                      {connected ? (
                        <p className="mt-0.5 flex flex-wrap gap-x-3 text-2xs">
                          <span className="text-ok">{demo.label} is connected.</span>
                          <a href={`#repository-${connected.id}`} className="text-gold hover:text-gold-bright">View repository</a>
                          <Link to={`/pull-requests?repository=${encodeURIComponent(demo.name)}`} className="text-gold hover:text-gold-bright">Its pull requests</Link>
                          <Link to="/" className="text-gold hover:text-gold-bright">Start a shift</Link>
                        </p>
                      ) : <p className="mt-0.5 truncate text-2xs text-ink-3" title={demo.title}>{demo.summary}</p>}
                    </div>
                    {!connected && <Button size="sm" variant="primary" busy={busy && value === demo.url} disabled={busy} onClick={() => tryDemo(demo.url)}>Try {demo.label}</Button>}
                  </div>
                );
              })}
              <form onSubmit={inspect} noValidate className="space-y-2.5">
                <Field label="Repository URL" htmlFor={inputId} error={error}>
                  <div className="flex gap-2">
                    <Input id={inputId} value={value} invalid={!!error} placeholder="https://github.com/owner/repository" autoComplete="off" spellCheck={false} className="font-mono"
                      onChange={(event) => { setValue(event.target.value); setError(null); }} />
                    <Button type="submit" icon={<Search className="size-3.5" />} busy={busy} aria-label="Inspect repository">Inspect</Button>
                  </div>
                </Field>
              </form>
              <Requirements />
              {failure && <FailurePanel code={failure} existing={existing} />}
              {proposal && status.data.limits && (
                <Review key={`${proposal.repository}:${proposal.revision}`} proposal={proposal} limits={status.data.limits} onCancel={() => setProposal(null)}
                  onApproved={(result) => { setProposal(null); setValue(''); setFailure(null); onRegistered(result); }} />
              )}
              <p className="text-2xs text-ink-4">Managed directory <Mono className="text-ink-3">{status.data.managedDirectory}</Mono></p>
            </>
          )}
      </div>
    </Panel>
  );
}

export function OnboardingNotice({ result }: { result: OnboardingResult }) {
  return (
    <div className="mt-1">
      {'open' in result.discovery
        ? <p className="text-ink-2">Policy <Mono>{result.policyId}</Mono> approved at {shortSha(result.revision)}. GitHub reports {result.discovery.open} open pull request{result.discovery.open === 1 ? '' : 's'}.</p>
        : <p className="text-bad">Registered, but PR discovery failed: {explain(new ApiError(502, result.discovery.error))} Use Discover PRs to retry.</p>}
      <Badge tone="muted" className="mt-1.5">Next: Mission Control → Start shift, then authorize the PR revisions to repair</Badge>
    </div>
  );
}
