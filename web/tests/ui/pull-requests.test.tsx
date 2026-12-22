import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { detail, job, repo } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const history = { ...job, id: 2, title: 'Previous product list revision', current: false, updatedAt: '2026-12-19T09:00:00.000Z' };

describe('Pull Requests', () => {
  it('shows current revisions by default, sorts history, and follows the repair link', async () => {
    installApi({ 'GET /api/jobs': () => json([history, job]), 'GET /api/jobs/1': () => json(detail) });
    renderAt('/pull-requests');
    const user = userEvent.setup();
    const link = await screen.findByRole('link', { name: job.title });
    expect(link).toHaveAttribute('href', '/repairs/1');
    expect(screen.queryByText(history.title)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Include historical' }));
    const rows = screen.getAllByTestId('job-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(job.title)).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Historical')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Current revisions' }));
    expect(screen.queryByText(history.title)).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId('job-row')).getByText(`#${job.number}`));
    const drawer = await screen.findByRole('dialog', { name: `#${job.number} · ${job.title}` });
    expect(within(drawer).getByText(job.headSha)).toBeInTheDocument();
    expect(within(drawer).getByText(job.baseSha)).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: /Open repair review/ })).toHaveAttribute('href', '/repairs/1');
    await user.click(within(drawer).getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('link', { name: job.title }));
    expect(await screen.findByRole('heading', { name: job.title })).toBeInTheDocument();
  });

  it('forwards repository and status filters and explains an empty result', async () => {
    const calls = installApi({
      'GET /api/repositories': () => json([repo]),
      'GET /api/jobs': ({ url }) => json(url.searchParams.has('status') ? [] : [job]),
    });
    renderAt('/pull-requests');
    const user = userEvent.setup();
    expect(await screen.findByRole('option', { name: repo.name })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Repository'), repo.name);
    await user.selectOptions(screen.getByLabelText('Status'), 'queued');
    expect(await screen.findByText('No pull requests match these filters')).toBeInTheDocument();
    const filtered = calls.filter((call) => call.path === '/api/jobs').at(-1);
    expect(Object.fromEntries(new URLSearchParams(filtered?.search))).toEqual({ repository: repo.name, status: 'queued' });
  });

  it('offers a retry after a failed job list and distinguishes a truly empty queue', async () => {
    let requests = 0;
    installApi({ 'GET /api/jobs': () => ++requests === 1 ? json({ error: 'internal_error' }, 500) : json([]) });
    renderAt('/pull-requests');
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No pull requests discovered yet')).toBeInTheDocument();
    expect(requests).toBe(2);
  });
});
