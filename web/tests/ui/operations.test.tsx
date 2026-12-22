import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Job } from '../../src/api/types.ts';
import { job, repo } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const queued: Job = { ...job, id: 2, number: 13, title: 'Fix low-stock threshold', headSha: 'c'.repeat(40), status: 'queued', runId: null, outcome: null };

describe('Repositories: PR discovery', () => {
  it('discovers open pull requests on request and refreshes the revision count', async () => {
    let jobs: Job[] = [];
    const calls = installApi({
      'GET /api/repositories': () => json([repo]),
      'GET /api/jobs': () => json(jobs),
      [`POST /api/repositories/${repo.id}/discover`]: () => { jobs = [queued]; return json({ repository: repo.name, open: 1, jobs }); },
    });
    renderAt('/repositories');
    expect(await screen.findByText('0 current PR revisions')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Discover PRs' }));
    expect(await screen.findByRole('status')).toHaveTextContent('GitHub reports 1 open pull request; 1 current revision in the queue.');
    expect(await screen.findByText('1 current PR revision')).toBeInTheDocument();
    const post = calls.find((call) => call.method === 'POST')!;
    expect(post.headers.get('X-Tywin-Console')).toBe('1');
    expect(post.body).toBeUndefined();
  });

  it('explains a busy queue and a paused repository', async () => {
    installApi({
      'GET /api/repositories': () => json([repo, { ...repo, id: 8, name: 'acme/paused', enabled: false }]),
      [`POST /api/repositories/${repo.id}/discover`]: () => json({ error: 'queue_busy' }, 409),
    });
    renderAt('/repositories');
    const buttons = await screen.findAllByRole('button', { name: 'Discover PRs' });
    expect(buttons[1]).toBeDisabled();
    await userEvent.click(buttons[0]!);
    expect(await screen.findByRole('alert')).toHaveTextContent(/a shift is running a job/);
  });
});

describe('Start shift: operational guards', () => {
  it('lists processed revisions but only lets the operator authorize queued ones', async () => {
    installApi({ 'GET /api/repositories': () => json([repo]), 'GET /api/jobs': () => json([job, queued]) });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Start shift' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a maintenance shift' });
    expect(await within(dialog).findByRole('checkbox', { name: /acme\/stockroom#12/ })).toBeDisabled();
    expect(within(dialog).getByText(/already processed; a new shift only runs queued revisions/)).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: /acme\/stockroom#13/ })).toBeEnabled();
  });

  it('refreshes revisions from GitHub before pinning', async () => {
    let jobs: Job[] = [];
    const calls = installApi({
      'GET /api/repositories': () => json([repo]),
      'GET /api/jobs': () => json(jobs),
      [`POST /api/repositories/${repo.id}/discover`]: () => { jobs = [queued]; return json({ repository: repo.name, open: 1, jobs }); },
      'POST /api/shifts': () => json({ error: 'shift_scheduler_busy' }, 409),
    });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Start shift' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a maintenance shift' });
    expect(await within(dialog).findByText(/Refresh from GitHub to discover them/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Refresh from GitHub' }));
    expect(await within(dialog).findByText('Revisions refreshed from GitHub.')).toBeInTheDocument();
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /acme\/stockroom#13/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start shift' }));
    // Duplicate-shift prevention comes from the real scheduler lock and is shown, not retried.
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Another shift holds the scheduler lock');
    expect(calls.filter((call) => call.method === 'POST' && call.path === '/api/shifts')).toHaveLength(1);
    await waitFor(() => expect(calls.find((call) => call.method === 'POST' && call.path === '/api/shifts')!.body).toMatchObject({
      authorizedPullRequests: [{ repository: repo.name, number: 13, baseSha: queued.baseSha, headSha: queued.headSha }] }));
  });

  it('disables Start while this server is running a shift', async () => {
    const { shiftView } = await import('./fixtures.ts');
    installApi({ 'GET /api/repositories': () => json([repo]), 'GET /api/shifts': () => json([shiftView({ process: 'running_here' })]) });
    renderAt('/');
    expect(await screen.findByRole('button', { name: 'Start shift' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
  });
});
