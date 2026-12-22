import { createHash } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PublicationView } from '../../src/api/types.ts';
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
  it('says so when the API has no publication routes', async () => {
    installApi(routes(() => json({ error: 'not_found' }, 404)));
    renderAt('/repairs/1');
    const section = await panel();
    expect(await within(section).findByText('Not available in this API server')).toBeInTheDocument();
  });

  it('shows a disabled publication configuration (503 from the real API)', async () => {
    installApi(routes(() => json({ error: 'publication_disabled', message: 'disabled' }, 503)));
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
    expect(within(section).getByRole('button', { name: 'Approve & Commit' })).toBeEnabled();
    expect(within(section).queryByRole('button', { name: /merge/i })).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('shows the exact patch, supports cancellation, and hands off only non-secret review data', async () => {
    const calls = installApi(routes(() => json(view())));
    const user = userEvent.setup();
    renderAt('/repairs/1');
    const action = await screen.findByRole('button', { name: 'Approve & Commit' });
    await user.click(action);
    const dialog = screen.getByRole('dialog', { name: 'Approve & Commit' });
    expect(within(dialog).getByText(`${job.repository} #${job.number}`)).toBeInTheDocument();
    expect(within(dialog).getByText(binding.headRef)).toBeInTheDocument();
    expect(within(dialog).getByText('Changed files').parentElement?.querySelectorAll('li').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('Exact patch').parentElement?.querySelector('pre')?.textContent).toBe(DIFF);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Awaiting local authorization/)).not.toBeInTheDocument();
    await user.click(action);
    const download = screen.getByRole('link', { name: 'Download approval file' });
    expect(download).toHaveAttribute('download', 'tywin-job-1-approval.json');
    const content = JSON.parse(decodeURIComponent(download.getAttribute('href')!.split(',')[1]!));
    expect(content).toEqual({ version: 1, jobId: job.id, repository: job.repository, repositoryId: job.repositoryId,
      prNumber: job.number, runId: job.runId, approval: { action: 'publish', ...binding, patchSha256: digest } });
    download.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await user.click(download);
    expect(screen.getByText(/Awaiting local authorization/)).toBeInTheDocument();
    expect(calls.every(({ method, headers }) => method === 'GET' && !headers.has('X-Tywin-Approval'))).toBe(true);
  });

  it('refreshes a persisted success into a commit link and removes the action', async () => {
    const commitSha = 'c'.repeat(40);
    let succeeded = false;
    installApi(routes(() => json(succeeded ? view({ publish: { eligible: false, error: 'already_attempted', message: 'Already published.' },
      publication: { id: 'pub-1', action: 'publish', state: 'succeeded', requestedAt: job.updatedAt, finishedAt: job.updatedAt,
        approval: { action: 'publish', ...binding, patchSha256: digest }, commitSha, checks: [], problem: null } }) : view())));
    renderAt('/repairs/1');
    await screen.findByRole('button', { name: 'Approve & Commit' });
    succeeded = true;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh publication status' }));
    expect(await screen.findByRole('link', { name: 'View on GitHub' })).toHaveAttribute('href', `https://github.com/${job.repository}/commit/${commitSha}`);
    expect(screen.getByText(commitSha)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve & Commit' })).not.toBeInTheDocument();
  });

  it('flags an approval binding that does not match the diff or the job revision', async () => {
    installApi(routes(() => json(view({ publish: { eligible: true, approval: { action: 'publish', ...binding, headSha: 'f'.repeat(40), patchSha256: '0'.repeat(64) } } }))));
    renderAt('/repairs/1');
    const section = await panel();
    await waitFor(() => expect(within(section).getByText('Does not match the diff shown')).toBeInTheDocument());
    expect(within(section).getByText('Differs from job')).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Approve & Commit' })).not.toBeInTheDocument();
  });

  it('shows a recorded uncertain publication without suggesting a retry', async () => {
    installApi(routes(() => json(view({
      publish: { eligible: false, error: 'already_attempted', message: 'This repair was already submitted.' },
      publication: { id: 'pub-1', action: 'publish', state: 'uncertain', requestedAt: '2026-12-21T02:00:00.000Z', finishedAt: null,
        approval: { action: 'publish', ...binding, patchSha256: digest }, commitSha: null, checks: [],
        problem: { error: 'github_write_uncertain', message: 'GitHub did not confirm the write.' } },
    }))));
    renderAt('/repairs/1');
    const section = await panel();
    expect(await within(section).findByText('uncertain')).toBeInTheDocument();
    expect(within(section).getByText(/Check the pull request on GitHub and do not resubmit/)).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Approve & Commit' })).not.toBeInTheDocument();
    expect(within(section).getByText(/github write uncertain · GitHub did not confirm the write/)).toBeInTheDocument();
  });

  it.each(['submitted', 'rejected'] as const)('shows a %s publication without a second action', async (state) => {
    installApi(routes(() => json(view({ publication: { id: 'pub-1', action: 'publish', state, requestedAt: job.updatedAt,
      finishedAt: state === 'rejected' ? job.updatedAt : null, approval: { action: 'publish', ...binding, patchSha256: digest },
      commitSha: null, checks: [], problem: null } }))));
    renderAt('/repairs/1');
    const section = await panel();
    expect(await within(section).findByText(state)).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Approve & Commit' })).not.toBeInTheDocument();
  });

  it('refreshes on request without writing', async () => {
    const calls = installApi(routes(() => json(view())));
    renderAt('/repairs/1');
    const section = await panel();
    await within(section).findByText('Eligible for approval');
    const reads = () => calls.filter((call) => call.path === '/api/jobs/1/publication').length;
    const before = reads();
    await userEvent.click(within(section).getByRole('button', { name: 'Refresh publication status' }));
    await waitFor(() => expect(reads()).toBe(before + 1));
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    expect(calls.every((call) => !call.headers.has('X-Tywin-Approval'))).toBe(true);
  });

  it('does not query publication for a job without a verified repair', async () => {
    const calls = installApi({ 'GET /api/jobs/1': () => json({ ...detail, diffAvailable: false, job: { ...job, status: 'rejected' } }) });
    renderAt('/repairs/1');
    expect(await within(await panel()).findByText(/This job is rejected/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/publication'))).toBe(false);
  });

  it('shows the check evidence recorded with a merge', async () => {
    installApi(routes(() => json(view({
      publish: { eligible: false, error: 'already_attempted', message: 'Already published.' },
      merge: { eligible: false, error: 'already_attempted', message: 'Already merged.' },
      publication: { id: 'pub-1', action: 'publish', state: 'succeeded', requestedAt: '2026-12-21T02:00:00.000Z', finishedAt: '2026-12-21T02:00:01.000Z',
        approval: { action: 'publish', ...binding, patchSha256: digest }, commitSha: '1'.repeat(40), checks: [], problem: null },
      merger: { id: 'merge-1', action: 'merge', state: 'succeeded', requestedAt: '2026-12-21T03:00:00.000Z', finishedAt: '2026-12-21T03:00:01.000Z',
        approval: { action: 'merge', ...binding, headSha: '1'.repeat(40) }, commitSha: '2'.repeat(40), problem: null,
        checks: [{ kind: 'sonar', name: 'SonarCloud Code Analysis', appId: 42, status: 'passed' }, { kind: 'ci', name: 'test', appId: 15368, status: 'passed' }] },
      checks: [],
    }))));
    renderAt('/repairs/1');
    const section = await panel();
    expect(await within(section).findByText('Checks verified before merge')).toBeInTheDocument();
    expect(within(section).getByText('SonarQube · SonarCloud Code Analysis')).toBeInTheDocument();
    expect(within(section).getByTitle('2'.repeat(40))).toBeInTheDocument();
  });

  it('lists failing tests after the repair as well as before', async () => {
    const failing = { ...detail, validation: [{ ...detail.validation[0]!, failed: 1, status: 'failed' as const, failures: ['GET /api/products > sorts by name'] }] };
    installApi({ ...routes(() => json({ error: 'not_found' }, 404)), 'GET /api/jobs/1': () => json(failing) });
    renderAt('/repairs/1');
    expect(await screen.findByText('1 failing test after repair')).toBeInTheDocument();
    expect(screen.getByText(/sorts by name/)).toBeInTheDocument();
  });
});
