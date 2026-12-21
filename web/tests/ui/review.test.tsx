import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DIFF, detail, job } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

describe('Repair Review', () => {
  it('shows before/after tests, agent findings and the verified diff', async () => {
    installApi({ 'GET /api/jobs/1': () => json(detail), 'GET /api/jobs/1/diff': () => new Response(DIFF) });
    renderAt('/repairs/1');
    expect(await screen.findByRole('heading', { name: job.title })).toBeInTheDocument();
    expect(screen.getByText('Before repair')).toBeInTheDocument();
    expect(screen.getByText('14')).toBeInTheDocument();
    expect(screen.getByText('The list route moved to /inventory/products.')).toBeInTheDocument();
    expect(screen.getByText('Verdict: approve')).toBeInTheDocument();
    const added = await screen.findByText((_, element) => element?.tagName === 'TD' && element.textContent === "  router.get('/products', handler);");
    expect(added.closest('tr')).toHaveClass('text-ok');
    expect(screen.getByRole('link', { name: /repair\.diff/ })).toHaveAttribute('href', '/api/jobs/1/diff');
  });

  it('explains why no diff is served for a historical revision', async () => {
    const calls = installApi({ 'GET /api/jobs/1': () => json({ ...detail, diffAvailable: false, job: { ...job, current: false } }) });
    renderAt('/repairs/1');
    expect(await screen.findByText(/A newer revision of this pull request exists/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/diff'))).toBe(false);
  });

  it('shows a not-found state for an unknown job', async () => {
    installApi({ 'GET /api/jobs/99': () => json({ error: 'job_not_found' }, 404) });
    renderAt('/repairs/99');
    await waitFor(() => expect(screen.getByText('This job does not exist.')).toBeInTheDocument());
  });
});
