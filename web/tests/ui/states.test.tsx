import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { installApi, json, renderAt } from './harness.tsx';

describe('connection states', () => {
  it('puts the connection tooltip trigger in the keyboard tab order', async () => {
    installApi({ 'GET /console/status': () => json({ upstream: 'http://127.0.0.1:4317', state: 'online', latencyMs: 24, checkedAt: new Date().toISOString() }) });
    renderAt('/');
    const trigger = await screen.findByRole('button', { name: 'API connected' });
    expect(trigger).toHaveAttribute('type', 'button');
    for (let tab = 0; tab < 12 && document.activeElement !== trigger; tab++) await userEvent.tab();
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAccessibleName('API connected');
  });

  it('shows an unauthorized banner when the API rejects the console token', async () => {
    installApi({
      'GET /console/status': () => json({ upstream: 'http://127.0.0.1:4317', state: 'unauthorized', latencyMs: 2, checkedAt: new Date().toISOString() }),
      'GET /api/shifts': () => json({ error: 'unauthorized' }, 401),
    });
    renderAt('/');
    expect((await screen.findAllByText(/rejected the console token/)).length).toBeGreaterThan(0);
    expect(await screen.findByText('Not authorized')).toBeInTheDocument();
  });

  it('shows a disconnected state when the API is unreachable', async () => {
    installApi({
      'GET /console/status': () => json({ upstream: 'http://127.0.0.1:4317', state: 'unreachable', latencyMs: null, checkedAt: new Date().toISOString() }),
      'GET /api/shifts': () => json({ error: 'backend_unreachable' }, 502),
    });
    renderAt('/');
    expect((await screen.findAllByText(/is not reachable/)).length).toBeGreaterThan(0);
    expect(await screen.findByText('Tywin API disconnected')).toBeInTheDocument();
  });

  it('shows a console-offline state when the proxy itself is down', async () => {
    installApi({ 'GET /console/status': () => { throw new TypeError('Failed to fetch'); } });
    renderAt('/settings');
    expect(await screen.findByText(/console server is not responding/)).toBeInTheDocument();
  });

  it('renders a not-found page for unknown routes', async () => {
    installApi();
    renderAt('/nowhere');
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
  });
});

describe('Mission Control while the API is unreachable', () => {
  it('does not claim there is no shift', async () => {
    installApi({ 'GET /api/shifts': () => json({ error: 'backend_unreachable' }, 502), 'GET /api/jobs': () => json({ error: 'backend_unreachable' }, 502),
      'GET /api/repositories': () => json({ error: 'backend_unreachable' }, 502) });
    renderAt('/');
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(screen.queryByText('There is no shift yet. Events appear here as soon as one starts.')).not.toBeInTheDocument();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
  });
});
