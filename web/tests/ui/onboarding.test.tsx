import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Job, PolicyReadiness, Repository } from '../../src/api/types.ts';
import { job, repo, shiftView } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const ledger: Repository = { ...repo, id: 8, name: 'acme/ledger', policy: { ...repo.policy, repository: '/checkout/ledger' } };
const ok = (check: PolicyReadiness['checks'][number]['check']) => ({ check, ok: true, code: null });
const summary = { editable: ['src/'], tests: ['test'], install: true, loopback: false, model: { attemptsPerRole: 1, requestsPerAttempt: 1, timeoutSeconds: 45 },
  testTimeoutSeconds: 90, revision: 'main', commit: 'f'.repeat(40), sonar: false };
const policies: PolicyReadiness[] = [
  { policyId: 'ledger', repository: 'acme/ledger', ready: true, registered: null, checks: ['policy', 'checkout', 'origin', 'tests', 'lockfile'].map((c) => ok(c as never)),
    policy: { ...summary, checkout: '/checkout/ledger' } },
  { policyId: 'stockroom', repository: 'acme/stockroom', ready: true, registered: { id: 7, enabled: true }, checks: [ok('policy'), ok('checkout'), ok('origin'), ok('tests')],
    policy: { ...summary, checkout: '/checkout/stockroom' } },
  { policyId: 'broken', repository: 'acme/broken', ready: false, registered: null,
    checks: [ok('policy'), ok('checkout'), ok('origin'), { check: 'lockfile', ok: false, code: 'lockfile_missing' }], policy: { ...summary, checkout: '/checkout/broken' } },
];

describe('Add repository', () => {
  it('lists approved policies with readiness and only offers ready, unregistered ones', async () => {
    installApi({ 'GET /api/repositories': () => json([repo]), 'GET /api/policies': () => json(policies) });
    renderAt('/repositories');
    await userEvent.click(await screen.findByRole('button', { name: 'Advanced: operator-approved policies' }));
    const group = await screen.findByRole('radiogroup', { name: 'Approved policies' });
    expect(within(group).getByRole('radio', { name: 'Policy ledger' })).toBeEnabled();
    expect(within(group).getByRole('radio', { name: 'Policy stockroom' })).toBeDisabled();
    expect(within(group).getByRole('radio', { name: 'Policy broken' })).toBeDisabled();
    expect(within(group).getByText(/package-lock.json is not committed/)).toBeInTheDocument();
    expect(within(group).getByText('Registered')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select a ready policy' })).toBeDisabled();
    expect(screen.queryByLabelText('Policy alias')).not.toBeInTheDocument();
  });

  it('registers the selected policy by alias and discovers its pull requests automatically', async () => {
    let registered: Repository[] = [repo];
    const calls = installApi({
      'GET /api/repositories': () => json(registered),
      'GET /api/policies': () => json(policies),
      'POST /api/repositories': () => { registered = [repo, ledger]; return json(ledger, 201); },
      'POST /api/repositories/8/discover': () => json({ repository: 'acme/ledger', open: 3, jobs: [job, job, job] }),
    });
    renderAt('/repositories');
    await userEvent.click(await screen.findByRole('button', { name: 'Advanced: operator-approved policies' }));
    await userEvent.click(await screen.findByRole('radio', { name: 'Policy ledger' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add acme/ledger' }));
    expect(await screen.findByText('Registered acme/ledger.')).toBeInTheDocument();
    expect(await screen.findByText('GitHub reports 3 open pull requests; 3 current revisions queued for review.')).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => [call.path, call.body])).toEqual([['/api/repositories', { repository: 'acme/ledger', policyId: 'ledger' }], ['/api/repositories/8/discover', undefined]]);
    // The new repository row appears next to the policy card.
    expect(await screen.findByRole('article', { name: 'acme/ledger' })).toBeInTheDocument();
  });

  it('keeps the registration and reports a failed automatic discovery', async () => {
    installApi({
      'GET /api/policies': () => json(policies),
      'POST /api/repositories': () => json(ledger, 201),
      'POST /api/repositories/8/discover': () => json({ error: 'github_http_429' }, 502),
    });
    renderAt('/repositories');
    await userEvent.click(await screen.findByRole('button', { name: 'Advanced: operator-approved policies' }));
    await userEvent.click(await screen.findByRole('radio', { name: 'Policy ledger' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add acme/ledger' }));
    expect(await screen.findByText('Registered acme/ledger.')).toBeInTheDocument();
    expect(await screen.findByText(/Automatic PR discovery failed: GitHub rate-limited/)).toBeInTheDocument();
  });

  it('shows a registration error without leaving the form', async () => {
    installApi({ 'GET /api/policies': () => json(policies), 'POST /api/repositories': () => json({ error: 'github_origin_mismatch' }, 422) });
    renderAt('/repositories');
    await userEvent.click(await screen.findByRole('button', { name: 'Advanced: operator-approved policies' }));
    await userEvent.click(await screen.findByRole('radio', { name: 'Policy ledger' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add acme/ledger' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("does not have this GitHub repository as its origin");
  });

  it('explains an empty policy registry', async () => {
    installApi({ 'GET /api/policies': () => json([]) });
    renderAt('/repositories');
    await userEvent.click(await screen.findByRole('button', { name: 'Advanced: operator-approved policies' }));
    expect(await screen.findByText(/No policies are approved on this server/)).toBeInTheDocument();
  });
});

describe('Multiple repositories', () => {
  const ledgerJob: Job = { ...job, id: 20, repository: 'acme/ledger', repositoryId: 8, headRepositoryId: 8, number: 4, title: 'Ledger fix', headSha: 'd'.repeat(40), status: 'queued', runId: null, outcome: null };
  const stockJob: Job = { ...job, id: 21, number: 13, title: 'Stock fix', headSha: 'c'.repeat(40), status: 'queued', runId: null, outcome: null };

  it('pins queued revisions from two repositories in one shift', async () => {
    const calls = installApi({
      'GET /api/repositories': () => json([repo, ledger]),
      'GET /api/jobs': () => json([job, stockJob, ledgerJob]),
      'POST /api/shifts': () => json(shiftView({ process: 'running_here' }), 202),
    });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Start shift' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a maintenance shift' });
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /acme\/ledger#4/ }));
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /acme\/stockroom#13/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start shift' }));
    await waitFor(() => expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      repositories: ['acme/stockroom', 'acme/ledger'],
      authorizedPullRequests: [
        { repository: 'acme/ledger', number: 4, baseSha: ledgerJob.baseSha, headSha: ledgerJob.headSha },
        { repository: 'acme/stockroom', number: 13, baseSha: stockJob.baseSha, headSha: stockJob.headSha },
      ] }));
  });

  it('drops pins from a repository that is deselected before starting', async () => {
    const calls = installApi({
      'GET /api/repositories': () => json([repo, ledger]),
      'GET /api/jobs': () => json([stockJob, ledgerJob]),
      'POST /api/shifts': () => json(shiftView({ process: 'running_here' }), 202),
    });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Start shift' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a maintenance shift' });
    const pin = await within(dialog).findByRole('checkbox', { name: /acme\/ledger#4/ });
    expect(pin).toBeEnabled();
    await userEvent.click(pin);
    expect(pin).toBeChecked();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'acme/ledger' }));
    expect(within(dialog).queryByRole('checkbox', { name: /acme\/ledger#4/ })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Start a monitoring-only shift' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start monitoring-only shift' }));
    await waitFor(() => expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({ repositories: ['acme/stockroom'], authorizedPullRequests: [] }));
  });

  it('shows a per-repository breakdown on Mission Control from queue rows', async () => {
    installApi({
      'GET /api/repositories': () => json([repo, { ...ledger, enabled: false }]),
      'GET /api/jobs': () => json([job, stockJob, ledgerJob, { ...ledgerJob, id: 22, number: 5, status: 'failed' }]),
    });
    renderAt('/');
    const table = within(await screen.findByRole('region', { name: 'Repositories breakdown' }));
    const rows = await table.findAllByRole('row');
    const cells = rows.slice(1).map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
    expect(cells).toEqual([['acme/stockroom', 'Enabled', '2', '1', '1', '0', '0'], ['acme/ledger', 'Paused', '2', '1', '0', '0', '1']]);
  });
});
