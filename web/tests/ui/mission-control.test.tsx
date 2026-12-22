import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { event, job, repo, shiftId, shiftView } from './fixtures.ts';
import { installApi, json, renderAt, sse } from './harness.tsx';

const base = (overrides = {}) => ({
  'GET /api/repositories': () => json([repo]),
  'GET /api/jobs': () => json([job]),
  'GET /api/shifts': () => json([shiftView()]),
  [`GET /api/shifts/${shiftId}/recovery`]: () => json([]),
  [`GET /api/shifts/${shiftId}/events`]: () => sse([
    { id: 120, event: event('shift.started') },
    { id: 260, event: event('agent.attempt.started', { role: 'investigator', attempt: 1 }) },
  ]),
  ...overrides,
});

describe('Mission Control', () => {
  it('labels an unobserved shift as not running here, not as interrupted', async () => {
    installApi(base());
    renderAt('/');
    expect(await screen.findByText('Not running in this server')).toBeInTheDocument();
    expect(screen.getByText(/No interruption has been recorded/)).toBeInTheDocument();
    expect(screen.queryByText(/^Interrupted$/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
  });

  it('shows recorded interruption evidence from the recovery endpoint', async () => {
    installApi(base({ [`GET /api/shifts/${shiftId}/recovery`]: () => json([event('job.interrupted', { outcome: 'worker_interrupted' })]) }));
    renderAt('/');
    expect(await screen.findByText(/Recorded evidence: 1 interruption, 0 recoveries/)).toBeInTheDocument();
  });

  it('streams formatted execution events into the terminal', async () => {
    installApi(base());
    renderAt('/');
    const terminal = await screen.findByTestId('event-terminal');
    await waitFor(() => expect(terminal.textContent).toContain('Investigator · attempt 1 started'));
    expect(terminal.textContent).toContain('Shift started');
    expect(await screen.findByText('Live')).toBeInTheDocument();
  });

  it('resumes the shift through the API with the console header', async () => {
    const calls = installApi(base({ [`POST /api/shifts/${shiftId}/resume`]: () => json(shiftView({ process: 'running_here' }), 202) }));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    const dialog = screen.getByRole('dialog', { name: 'Resume this shift?' });
    expect(calls.some((call) => call.path.endsWith('/resume'))).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resume shift' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/resume'))).toBe(true));
    const resume = calls.find((call) => call.path.endsWith('/resume'))!;
    expect(resume.headers.get('X-Tywin-Console')).toBe('1');
    expect(resume.headers.has('Authorization')).toBe(false);
  });

  it('confirms before requesting a cooperative stop', async () => {
    const calls = installApi(base({ 'GET /api/shifts': () => json([shiftView({ process: 'running_here' })]),
      [`POST /api/shifts/${shiftId}/stop`]: () => json(shiftView({ process: 'running_here', stopRequested: true }), 202) }));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    const dialog = screen.getByRole('dialog', { name: 'Stop this shift?' });
    expect(calls.some((call) => call.path.endsWith('/stop'))).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Request stop' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(true));
  });

  it('validates and starts a shift with the documented ShiftConfig', async () => {
    const calls = installApi(base({ 'GET /api/shifts': () => json([]), 'POST /api/shifts': () => json(shiftView({ process: 'running_here' }), 202) }));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Start shift' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a maintenance shift' });
    const retries = within(dialog).getByLabelText('Max retries');
    // With no revision selected the shift is monitoring-only, which must be confirmed explicitly.
    const start = within(dialog).getByRole('button', { name: 'Start monitoring-only shift' });
    expect(start).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Start a monitoring-only shift' }));
    await userEvent.clear(retries);
    await userEvent.type(retries, '9');
    await userEvent.click(start);
    expect(within(dialog).getByText('Allowed range is 0–3.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    await userEvent.clear(retries);
    await userEvent.type(retries, '1');
    await userEvent.click(start);
    await waitFor(() => expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      repositories: ['acme/stockroom'], durationSeconds: 3600, discoverySeconds: 300, jobTimeoutSeconds: 900, maxJobs: 3, maxRetries: 1, maxModelRequests: 12,
      // Exact-revision mode is the default; with nothing selected the shift is monitoring-only.
      authorizedPullRequests: [],
    }));
  });

  it('shows an empty state when there are no shifts', async () => {
    installApi();
    renderAt('/');
    expect(await screen.findByText('No shifts yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing is streaming')).toBeInTheDocument();
  });
});
