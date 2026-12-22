import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { repo } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

async function register(repository: string, alias: string) {
  await userEvent.click(await screen.findByRole('button', { name: 'Advanced: operator-approved policies' }));
  await userEvent.type(await screen.findByLabelText('GitHub repository'), repository);
  await userEvent.type(screen.getByLabelText('Policy alias'), alias);
  await userEvent.click(screen.getByRole('button', { name: 'Register repository' }));
}

describe('Repositories', () => {
  it('validates the policy alias locally before calling the API', async () => {
    const calls = installApi();
    renderAt('/repositories');
    await register('acme/stockroom', '../policy.json');
    expect(await screen.findByText(/Paths are not accepted/)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows server validation feedback on the policy field', async () => {
    installApi({ 'POST /api/repositories': () => json({ error: 'policy_not_found' }, 404) });
    renderAt('/repositories');
    await register('acme/stockroom', 'unknown');
    expect(await screen.findByText(/No policy is configured under this alias/)).toBeInTheDocument();
    expect(screen.getByLabelText('Policy alias')).toHaveAttribute('aria-invalid', 'true');
  });

  it('registers with alias only and shows the policy for registered repositories', async () => {
    const calls = installApi({ 'POST /api/repositories': () => json(repo, 201) });
    renderAt('/repositories');
    await register('acme/stockroom', 'stockroom');
    expect(await screen.findByText('Registered acme/stockroom.')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ repository: 'acme/stockroom', policyId: 'stockroom' });
  });

  it('pauses monitoring through the API', async () => {
    const calls = installApi({ 'GET /api/repositories': () => json([repo]), 'POST /api/repositories/7/pause': () => json({ ...repo, enabled: false }) });
    renderAt('/repositories');
    // Policy details live in the row's expandable detail view.
    await userEvent.click(await screen.findByRole('button', { name: 'Details' }));
    expect(await screen.findByText('/checkout/stockroom')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(calls.some((call) => call.method === 'POST' && call.path === '/api/repositories/7/pause')).toBe(true);
  });

  it('shows an empty state with no repositories', async () => {
    installApi();
    renderAt('/repositories');
    expect(await screen.findByText('No repositories registered')).toBeInTheDocument();
  });
});
