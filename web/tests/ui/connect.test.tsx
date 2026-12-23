import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { OnboardingProposal, OnboardingStatus, Repository } from '../../src/api/types.ts';
import { validateRepositoryInput } from '../../src/components/ConnectRepository.tsx';
import { repo } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const status: OnboardingStatus = { enabled: true, managedDirectory: '/state/tywin-repositories', githubCredentials: true,
  defaults: { model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 }, testTimeoutSeconds: 90, loopback: false },
  limits: { attemptsPerRole: [1, 2], requestsPerAttempt: [1, 2], timeoutSeconds: [30, 120], testTimeoutSeconds: [30, 600] } };
const proposal: OnboardingProposal = {
  repository: 'acme/ledger', githubId: 8, defaultBranch: 'main', revision: 'e'.repeat(40), policyId: 'gh-acme-ledger', checkout: '/state/tywin-repositories/acme--ledger',
  packageManager: 'npm', lockfileVersion: 3, dependencies: { total: 40, cached: 38, missing: 2, unsupported: 0 },
  testScripts: [{ name: 'test', command: 'vitest run', supported: true, reason: null }, { name: 'test:e2e', command: 'playwright test', supported: false, reason: 'Only one-shot Vitest scripts' }],
  editableCandidates: [{ path: 'packages/api/src/', files: 4, conventional: true }, { path: 'src/', files: 12, conventional: true }], problems: [],
  warnings: ['2 of 40 locked dependencies are not in the local npm cache.'],
  suggested: { editable: ['packages/api/src/', 'src/'], tests: ['test'], install: true, loopback: false, testTimeoutSeconds: 90, model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 } },
};
const ledger: Repository = { ...repo, id: 8, name: 'acme/ledger' };

const connect = async (input: string) => {
  await userEvent.type(await screen.findByLabelText('Repository URL'), input);
  await userEvent.click(screen.getByRole('button', { name: 'Inspect repository' }));
};

describe('repository URL validation', () => {
  it.each([
    ['acme/ledger', null], ['https://github.com/acme/ledger', null], ['https://github.com/acme/ledger.git', null],
    ['git@github.com:acme/ledger.git', /SSH is not supported/], ['https://tok@github.com/acme/ledger', /Remove credentials/],
    ['http://github.com/acme/ledger', /Only https/], ['https://gitlab.com/acme/ledger', /github.com are supported/],
    ['https://github.com/acme/ledger/pulls', /repository root URL/], ['/etc/passwd', /Enter owner\/repository/], ['', /Enter a GitHub repository/],
  ])('%s', (input, expected) => {
    const result = validateRepositoryInput(input);
    if (expected === null) expect(result).toBeNull(); else expect(result).toMatch(expected);
  });
});

describe('Connect a GitHub repository', () => {
  it('rejects malformed input locally without calling the server', async () => {
    const calls = installApi({ 'GET /api/onboarding': () => json(status) });
    renderAt('/repositories');
    await connect('https://user:pw@github.com/acme/ledger');
    expect(await screen.findByText(/Remove credentials from the URL/)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('inspects, lets the operator review a conservative policy, confirms and registers', async () => {
    let repositories: Repository[] = [repo];
    const calls = installApi({
      'GET /api/onboarding': () => json(status),
      'GET /api/repositories': () => json(repositories),
      'POST /api/onboarding/inspect': () => json(proposal),
      'POST /api/onboarding/approve': () => { repositories = [repo, ledger]; return json({ repository: ledger, policyId: 'gh-acme-ledger', revision: proposal.revision, discovery: { open: 2 } }, 201); },
    });
    renderAt('/repositories');
    await connect('https://github.com/acme/ledger');
    const review = await screen.findByLabelText('Suggested policy');
    expect(within(review).getByText(`main @ ${'e'.repeat(8)}`)).toBeInTheDocument();
    expect(within(review).getByText('38 of 40 in the offline npm cache')).toBeInTheDocument();
    expect(within(review).getByText('npm run prepare-dependencies -- acme/ledger')).toBeInTheDocument();
    const e2e = within(review).getByText('npm run test:e2e').closest('label')!.querySelector('input')!;
    expect(e2e).toBeDisabled();
    expect(within(review).getByLabelText('Attempts per specialist')).toHaveValue(1);
    expect(within(review).getByText(/At most 3 model requests per PR revision/)).toBeInTheDocument();

    // The operator narrows the editable scope and allows loopback.
    await userEvent.click(within(review).getByText('packages/api/src/').closest('label')!.querySelector('input')!);
    await userEvent.click(within(review).getByLabelText(/Allow loopback network/));
    await userEvent.click(within(review).getByRole('button', { name: 'Review and approve' }));
    const dialog = screen.getByRole('dialog', { name: 'Approve this repair policy?' });
    expect(calls.some((call) => call.path === '/api/onboarding/approve')).toBe(false);
    expect(within(dialog).getByText('Loopback only')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and register' }));

    expect(await screen.findByText('Registered acme/ledger.')).toBeInTheDocument();
    expect(screen.getByText(/GitHub reports 2 open pull requests/)).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => call.path)).toEqual(['/api/onboarding/inspect', '/api/onboarding/approve']);
    expect(posts[0]!.body).toEqual({ repository: 'https://github.com/acme/ledger' });
    expect(posts[1]!.body).toEqual({ repository: 'acme/ledger', revision: proposal.revision, editable: ['src/'], tests: ['test'], install: true, loopback: true,
      testTimeoutSeconds: 90, model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 } });
    expect(JSON.stringify(posts.map((call) => call.body))).not.toContain('/state/');
    // The new repository row appears (its name is split into owner and repository spans).
    expect(await screen.findByRole('article', { name: 'acme/ledger' })).toBeInTheDocument();
  });

  it('blocks approval for an unsupported project and explains why', async () => {
    installApi({ 'GET /api/onboarding': () => json(status),
      'POST /api/onboarding/inspect': () => json({ ...proposal, problems: ['unsupported_package_manager', 'lockfile_missing'], warnings: [] }) });
    renderAt('/repositories');
    await connect('acme/ledger');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Yarn, pnpm or Bun/);
    expect(alert).toHaveTextContent(/package-lock.json is not committed/);
    expect(screen.getByRole('button', { name: 'Review and approve' })).toBeDisabled();
  });

  it.each([
    ['repository_not_found_or_private', 404, /start the API with a read-only GH_TOKEN/],
    ['repository_already_registered', 409, /already registered/],
    ['github_http_403', 502, /GitHub refused the request/],
    ['repository_clone_failed', 502, /could not clone the repository/],
  ])('shows an actionable error for %s', async (code, statusCode, message) => {
    installApi({ 'GET /api/onboarding': () => json(status), 'POST /api/onboarding/inspect': () => json({ error: code }, statusCode) });
    renderAt('/repositories');
    await connect('acme/ledger');
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('reports a moved default branch at approval and keeps the review open', async () => {
    installApi({ 'GET /api/onboarding': () => json(status), 'POST /api/onboarding/inspect': () => json({ ...proposal, warnings: [] }),
      'POST /api/onboarding/approve': () => json({ error: 'onboarding_revision_changed' }, 409) });
    renderAt('/repositories');
    await connect('acme/ledger');
    await userEvent.click(await screen.findByRole('button', { name: 'Review and approve' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve and register' }));
    expect(await screen.findByText(/default branch moved since inspection/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('warns when the API has no GitHub token and hides itself when onboarding is unavailable', async () => {
    installApi({ 'GET /api/onboarding': () => json({ ...status, githubCredentials: false }) });
    const first = renderAt('/repositories');
    expect(await screen.findByText(/only public repositories can be connected/)).toBeInTheDocument();
    first.unmount();
    installApi({ 'GET /api/onboarding': () => json({ enabled: false }) });
    renderAt('/repositories');
    expect(await screen.findByText(/Onboarding is disabled on this server/)).toBeInTheDocument();
  });
});

describe('Try Stockroom and error guidance', () => {
  const stockroomRepo: Repository = { ...repo, id: 1503362593, name: 'varunchauhan12/stockroom' };
  const stockroomProposal = { ...proposal, repository: 'varunchauhan12/stockroom', policyId: 'gh-varunchauhan12-stockroom', warnings: [], dependencies: { total: 251, cached: 251, missing: 0, unsupported: 0 } };

  it('runs the real inspection and approval for Stockroom and discovers its PRs', async () => {
    let repositories: Repository[] = [];
    const calls = installApi({
      'GET /api/onboarding': () => json(status),
      'GET /api/repositories': () => json(repositories),
      'POST /api/onboarding/inspect': () => json(stockroomProposal),
      'POST /api/onboarding/approve': () => { repositories = [stockroomRepo]; return json({ repository: stockroomRepo, policyId: 'gh-varunchauhan12-stockroom', revision: proposal.revision, discovery: { open: 6 } }, 201); },
    });
    renderAt('/repositories');
    expect(await screen.findByText(/Supported projects/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Try Stockroom' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Review and approve' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve and register' }));
    expect(await screen.findByText(/GitHub reports 6 open pull requests/)).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST').map((call) => [call.path, (call.body as { repository: string }).repository]))
      .toEqual([['/api/onboarding/inspect', 'https://github.com/varunchauhan12/stockroom'], ['/api/onboarding/approve', 'varunchauhan12/stockroom']]);
    expect(calls.some((call) => call.path === '/api/shifts' && call.method === 'POST')).toBe(false);
    // Stockroom's tests start a local server, so its review pre-selects loopback; the approval carries it.
    expect((calls.find((call) => call.path === '/api/onboarding/approve')!.body as { loopback: boolean }).loopback).toBe(true);
    expect(await screen.findByText('Stockroom is connected.')).toBeInTheDocument();
  });

  it('connects Dispatch through the same review, without loopback', async () => {
    const dispatchRepo: Repository = { ...repo, id: 1507222285, name: 'varunchauhan12/dispatch' };
    let repositories: Repository[] = [];
    const calls = installApi({
      'GET /api/onboarding': () => json(status),
      'GET /api/repositories': () => json(repositories),
      'POST /api/onboarding/inspect': () => json({ ...stockroomProposal, repository: 'varunchauhan12/dispatch', policyId: 'gh-varunchauhan12-dispatch' }),
      'POST /api/onboarding/approve': () => { repositories = [dispatchRepo]; return json({ repository: dispatchRepo, policyId: 'gh-varunchauhan12-dispatch', revision: proposal.revision, discovery: { open: 5 } }, 201); },
    });
    renderAt('/repositories');
    await userEvent.click(await screen.findByRole('button', { name: 'Try Dispatch' }));
    expect(await screen.findByLabelText(/Allow loopback network/)).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Review and approve' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve and register' }));
    expect(await screen.findByText(/GitHub reports 5 open pull requests/)).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => [call.path, (call.body as { repository: string }).repository]))
      .toEqual([['/api/onboarding/inspect', 'https://github.com/varunchauhan12/dispatch'], ['/api/onboarding/approve', 'varunchauhan12/dispatch']]);
    expect((posts[1]!.body as { loopback: boolean }).loopback).toBe(false);
    expect(await screen.findByText('Dispatch is connected.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Stockroom' })).toBeInTheDocument();
  });

  it('links to the existing Stockroom entry instead of onboarding it again', async () => {
    const calls = installApi({ 'GET /api/onboarding': () => json(status), 'GET /api/repositories': () => json([stockroomRepo]) });
    renderAt('/repositories');
    expect(await screen.findByText('Stockroom is connected.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View repository' })).toHaveAttribute('href', '#repository-1503362593');
    expect(screen.getByRole('link', { name: 'Its pull requests' })).toHaveAttribute('href', '/pull-requests?repository=varunchauhan12%2Fstockroom');
    expect(screen.queryByRole('button', { name: 'Try Stockroom' })).not.toBeInTheDocument();
    expect(document.getElementById('repository-1503362593')).not.toBeNull();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('links to an existing entry when a typed repository is already registered', async () => {
    installApi({ 'GET /api/onboarding': () => json(status), 'GET /api/repositories': () => json([stockroomRepo]),
      'POST /api/onboarding/inspect': () => json({ error: 'repository_already_registered' }, 409) });
    renderAt('/repositories');
    await connect('https://github.com/varunchauhan12/stockroom.git');
    const panel = await screen.findByRole('alert', { name: 'Already connected' });
    expect(within(panel).getByRole('link', { name: /View varunchauhan12\/stockroom/ })).toHaveAttribute('href', '#repository-1503362593');
  });

  it.each([
    ['repository_clone_failed', 502, 'Could not reach GitHub or the Tywin API', /internet connection/],
    ['github_http_401', 502, 'GitHub access problem', /invalid or expired/],
    ['repository_not_found_or_private', 404, 'GitHub access problem', /private repository, restart Tywin with a read-only GH_TOKEN/],
    ['unsupported_repository_host', 400, 'Repository address not accepted', /owner\/repository/],
  ])('categorizes %s with a resolution', async (code, statusCode, title, resolution) => {
    installApi({ 'GET /api/onboarding': () => json(status), 'POST /api/onboarding/inspect': () => json({ error: code }, statusCode) });
    renderAt('/repositories');
    await connect('acme/ledger');
    const panel = await screen.findByRole('alert', { name: title });
    expect(within(panel).getByText(resolution)).toBeInTheDocument();
  });

  it('shows unsupported structure with per-problem fixes, and dependency prerequisites separately', async () => {
    installApi({ 'GET /api/onboarding': () => json(status),
      'POST /api/onboarding/inspect': () => json({ ...proposal, problems: ['package_json_not_at_root', 'unsupported_test_runner'], warnings: [] }) });
    const view = renderAt('/repositories');
    await connect('acme/ledger');
    const blocked = await screen.findByRole('alert', { name: 'Unsupported project structure' });
    expect(within(blocked).getByText(/only in a subfolder/)).toBeInTheDocument();
    expect(within(blocked).getByText(/"test": "vitest run"/)).toBeInTheDocument();
    view.unmount();
    installApi({ 'GET /api/onboarding': () => json(status), 'POST /api/onboarding/inspect': () => json(proposal) });
    renderAt('/repositories');
    await connect('acme/ledger');
    const prerequisite = await screen.findByLabelText('Dependency prerequisite');
    expect(within(prerequisite).getByText('npm run prepare-dependencies -- acme/ledger')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review and approve' })).toBeEnabled();
  });
});
