import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DIFF, detail, job } from './fixtures.ts';
import type { PublicationView } from '../../src/api/types.ts';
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

  it('shows persisted publication and check status without sending an approval', async () => {
    const commitSha = 'c'.repeat(40);
    const publication: PublicationView = {
      jobId: job.id, publish: { eligible: false, error: 'already_attempted', message: 'Already published.' },
      merge: { eligible: false, error: 'checks_stale', message: 'Check evidence does not match the published revision.' },
      publication: { id: 'operation', action: 'publish', state: 'succeeded', requestedAt: job.updatedAt, finishedAt: job.updatedAt,
        approval: { action: 'publish', baseRef: 'main', headRef: 'topic/fix', baseSha: job.baseSha, headSha: job.headSha, patchSha256: 'f'.repeat(64) },
        problem: null, checks: [], commitSha }, merger: null,
      checks: [{ kind: 'sonar', name: 'SonarCloud Code Analysis', appId: 42, status: 'stale' }],
    };
    const calls = installApi({ 'GET /api/jobs/1': () => json(detail), 'GET /api/jobs/1/diff': () => new Response(DIFF),
      'GET /api/jobs/1/publication': () => json(publication) });
    renderAt('/repairs/1');
    expect(await screen.findByText(publication.merge.eligible ? '' : publication.merge.message)).toBeInTheDocument();
    expect(screen.getByTitle(commitSha)).toBeInTheDocument();
    expect(screen.getByText('SonarQube · SonarCloud Code Analysis')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve|^merge$|^publish$/i })).not.toBeInTheDocument();
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('expands a recorded failure into its stack trace', async () => {
    const failure = 'GET /api/products > returns every product\nError: expected 200 "OK", got 404 "Not Found"\n    at list (<workspace>/tests/api/products.list.test.ts:8:73)';
    installApi({ 'GET /api/jobs/1': () => json({ ...detail, baseline: [{ ...detail.baseline[0]!, failures: [failure] }] }), 'GET /api/jobs/1/diff': () => new Response(DIFF) });
    renderAt('/repairs/1');
    const item = await screen.findByRole('button', { name: /returns every product/ });
    expect(item).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(item);
    expect(item).toHaveAttribute('aria-expanded', 'true');
    const trace = item.closest('li')!;
    expect(await within(trace).findByText('npm run test')).toBeInTheDocument();
    expect(within(trace).getByText('products.list.test.ts')).toBeInTheDocument();
    expect(screen.getByLabelText('Verification boundary')).toHaveTextContent('Local validationPassed');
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
