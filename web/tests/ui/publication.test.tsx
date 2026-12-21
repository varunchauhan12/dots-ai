import { createHash } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PublicationView } from '../../src/api/publication.ts';
import { DIFF, detail, job } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const digest = createHash('sha256').update(DIFF).digest('hex');
const binding = { baseSha: job.baseSha, headSha: job.headSha, baseRef: 'main', headRef: 'feature/products' };

const view = (overrides: Partial<PublicationView> = {}): PublicationView => ({
  jobId: 1,
  publish: { eligible: true, approval: { action: 'publish', ...binding, patchSha256: digest } },
  merge: { eligible: false, error: 'checks_pending', message: 'Required checks have not finished on the published commit.' },
  publication: null, merger: null,
  checks: [{ kind: 'ci', name: 'test', appId: 15368, status: 'pending' }],
  ...overrides,
});

const routes = (publication: () => Response) => ({
  'GET /api/jobs/1': () => json(detail),
  'GET /api/jobs/1/diff': () => new Response(DIFF),
  'GET /api/jobs/1/publication': publication,
});

const panel = async () => {
  const heading = await screen.findByRole('heading', { name: 'Publication and merge' });
  return heading.closest('section')!;
};

describe('Repair Review: publication and merge', () => {
  it('says so when the API has no publication routes, and offers no action', async () => {
    installApi(routes(() => json({ error: 'not_found' }, 404)));
    renderAt('/repairs/1');
    const section = await panel();
    expect(await within(section).findByText('Not available in this API server')).toBeInTheDocument();
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a disabled publication configuration', async () => {
    installApi(routes(() => json({ error: 'publication_disabled', message: 'disabled' }, 404)));
    renderAt('/repairs/1');
    expect(await within(await panel()).findByText('Publication is not configured')).toBeInTheDocument();
  });

  it('shows eligibility, checks and verifies the patch digest against the diff shown', async () => {
    const calls = installApi(routes(() => json(view())));
    renderAt('/repairs/1');
    const section = await panel();
    expect(await within(section).findByText('Eligible for approval')).toBeInTheDocument();
    expect(within(section).getByText('checks pending')).toBeInTheDocument();
    expect(within(section).getByText(/Required checks have not finished/)).toBeInTheDocument();
    expect(within(section).getByText(`main @ ${job.baseSha.slice(0, 8)}`)).toBeInTheDocument();
    await waitFor(() => expect(within(section).getByText('Matches the diff shown')).toBeInTheDocument());
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('flags an approval binding that does not match the diff or the job revision', async () => {
    installApi(routes(() => json(view({ publish: { eligible: true, approval: { action: 'publish', ...binding, headSha: 'f'.repeat(40), patchSha256: '0'.repeat(64) } } }))));
    renderAt('/repairs/1');
    const section = await panel();
    await waitFor(() => expect(within(section).getByText('Does not match the diff shown')).toBeInTheDocument());
    expect(within(section).getByText('Differs from job')).toBeInTheDocument();
  });

  it('shows a recorded uncertain publication without suggesting a retry', async () => {
    installApi(routes(() => json(view({
      publish: { eligible: false, error: 'already_attempted', message: 'This repair was already submitted.' },
      publication: { id: 'pub-1', action: 'publish', state: 'uncertain', requestedAt: '2026-12-21T02:00:00.000Z', finishedAt: null,
        approval: { action: 'publish', ...binding, patchSha256: digest }, commitSha: null,
        problem: { error: 'github_write_uncertain', message: 'GitHub did not confirm the write.' } },
    }))));
    renderAt('/repairs/1');
    const section = await panel();
    expect(await within(section).findByText('uncertain')).toBeInTheDocument();
    expect(within(section).getByText(/Check the pull request on GitHub before approving again/)).toBeInTheDocument();
    expect(within(section).getByText(/github write uncertain · GitHub did not confirm the write/)).toBeInTheDocument();
  });

  it('lists failing tests after the repair as well as before', async () => {
    const failing = { ...detail, validation: [{ ...detail.validation[0]!, failed: 1, status: 'failed' as const, failures: ['GET /api/products > sorts by name'] }] };
    installApi({ ...routes(() => json({ error: 'not_found' }, 404)), 'GET /api/jobs/1': () => json(failing) });
    renderAt('/repairs/1');
    expect(await screen.findByText('1 failing test after repair')).toBeInTheDocument();
    expect(screen.getByText(/sorts by name/)).toBeInTheDocument();
  });
});
