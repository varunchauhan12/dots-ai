import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Job } from '../../src/api/types.ts';
import { event, job, repo, shiftId, shiftView } from './fixtures.ts';
import { installApi, json, renderAt, sse } from './harness.tsx';

const second: Job = { ...job, id: 2, number: 13, title: 'Fix low-stock threshold', headSha: 'c'.repeat(40), status: 'queued', runId: null, outcome: null };
const fork: Job = { ...job, id: 3, number: 14, title: 'Fork contribution', headSha: 'd'.repeat(40), headRepositoryId: 99, status: 'queued', runId: null, outcome: null };
const historical: Job = { ...job, id: 4, number: 12, headSha: 'e'.repeat(40), current: false };

function start(overrides = {}) {
  return installApi({
    'GET /api/repositories': () => json([repo]),
    'GET /api/jobs': () => json([job, second, fork, historical]),
    'POST /api/shifts': () => json(shiftView({ process: 'running_here' }), 202),
    ...overrides,
  });
}

async function openDialog() {
  renderAt('/');
  await userEvent.click(await screen.findByRole('button', { name: 'Start shift' }));
  return screen.getByRole('dialog', { name: 'Start a maintenance shift' });
}

describe('Start shift: exact revision authorization', () => {
  it('lists current revisions and sends exactly the selected base and head SHAs', async () => {
    const calls = start();
    const dialog = await openDialog();
    const pick = await within(dialog).findByRole('checkbox', { name: `Authorize acme/stockroom#13 at head ${'c'.repeat(8)}` });
    // The historical row for #12 is not offered; only the current revision is.
    expect(within(dialog).getAllByRole('checkbox', { name: /acme\/stockroom#12/ })).toHaveLength(1);
    expect(within(dialog).getByText(/Monitoring only: no pull request is authorized/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Start monitoring-only shift' })).toBeDisabled();
    await userEvent.click(pick);
    expect(within(dialog).getByText(/1 revision authorized by full base and head SHA/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start shift' }));
    await waitFor(() => expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      repositories: ['acme/stockroom'],
      authorizedPullRequests: [{ repository: 'acme/stockroom', number: 13, baseSha: 'a'.repeat(40), headSha: 'c'.repeat(40) }],
    }));
  });

  it('does not allow authorizing a fork head', async () => {
    start();
    const dialog = await openDialog();
    const forkBox = await within(dialog).findByRole('checkbox', { name: /acme\/stockroom#14/ });
    expect(forkBox).toBeDisabled();
    expect(within(dialog).getByText(/head is not in the same repository/)).toBeInTheDocument();
  });

  it('omits the pin only when the operator explicitly chooses any current revision', async () => {
    const calls = start();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Any current revision' }));
    expect(within(dialog).getAllByRole('note')[0]).toHaveTextContent(/including commits pushed after you start it/);
    // Unpinned authorization needs an explicit acknowledgement before the shift can start.
    expect(within(dialog).getByRole('button', { name: 'Start shift' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /I authorize every current and future/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start shift' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')!.body).not.toHaveProperty('authorizedPullRequests');
  });

  it('blocks an exact-revision start when revisions cannot be loaded', async () => {
    const calls = start({ 'GET /api/jobs': () => json({ error: 'internal_error' }, 500) });
    const dialog = await openDialog();
    expect(await within(dialog).findByText(/Pull request revisions could not be loaded/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Start/ })).toBeDisabled();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('selects all eligible revisions of one repository and never the blocked ones', async () => {
    const calls = start();
    const dialog = await openDialog();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Select all eligible revisions in acme/stockroom' }));
    expect(within(dialog).getByText('1/1 eligible selected')).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: /acme\/stockroom#14/ })).not.toBeChecked();
    expect(within(dialog).getByText('1 revision selected')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start shift' }));
    await waitFor(() => expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      authorizedPullRequests: [{ repository: 'acme/stockroom', number: 13, headSha: 'c'.repeat(40) }] }));
  });

  it('shows the API validation message for a rejected authorization list', async () => {
    start({ 'POST /api/shifts': () => json({ error: 'invalid_shift_authorized_pull_requests' }, 400) });
    const dialog = await openDialog();
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /acme\/stockroom#13/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start shift' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/authorized pull request list is invalid/);
  });

  it('shows the pinned revisions of a running shift in the inspector', async () => {
    const pinned = shiftView({ process: 'running_here' });
    pinned.persisted.config.authorizedPullRequests = [{ repository: repo.name, number: 12, baseSha: job.baseSha, headSha: job.headSha }];
    installApi({
      'GET /api/repositories': () => json([repo]),
      'GET /api/shifts': () => json([pinned]),
      [`GET /api/shifts/${shiftId}/recovery`]: () => json([]),
      [`GET /api/shifts/${shiftId}/events`]: () => sse([{ id: 50, event: event('pr.revision_rejected', { baseSha: job.baseSha, headSha: 'f'.repeat(40), outcome: 'pr_revision_changed' }) }]),
    });
    renderAt('/');
    const terminal = await screen.findByTestId('event-terminal');
    await waitFor(() => expect(terminal.textContent).toContain('Revision not run · base or head changed since it was authorized'));
    await userEvent.click(screen.getByRole('button', { name: 'Inspect' }));
    const drawer = screen.getByRole('dialog', { name: 'Inspect shift' });
    expect(within(drawer).getByText('1 exact revision(s)')).toBeInTheDocument();
    expect(within(within(drawer).getByRole('list', { name: 'Authorized revisions' })).getByText(job.headSha)).toBeInTheDocument();
  });

  it('explains what resuming a stop-requested shift does before calling the API', async () => {
    const calls = installApi({
      'GET /api/repositories': () => json([repo]),
      'GET /api/shifts': () => json([shiftView({ stopRequested: true })]),
      [`GET /api/shifts/${shiftId}/recovery`]: () => json([]),
      [`GET /api/shifts/${shiftId}/events`]: () => sse([]),
      [`POST /api/shifts/${shiftId}/resume`]: () => json({ error: 'shift_scheduler_busy' }, 409),
    });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    const dialog = screen.getByRole('dialog', { name: 'Resume this shift?' });
    expect(within(dialog).getByText(/honor the stop/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resume shift' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Another shift holds the scheduler lock');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });
});
