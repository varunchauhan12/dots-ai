import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MorningBrief, ReportView } from '../../src/api/types.ts';
import { job, repo, shiftId, shiftView } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const brief = {
  schemaVersion: 1, shiftId, startedAt: '2026-12-20T08:00:00.000Z', endedAt: '2026-12-20T09:00:00.000Z', reason: 'deadline',
  timing: { executionMs: 1000, idleMs: 1000, downtimeMs: 0 }, unresolved: [], recovery: [],
  modelRequests: { observed: 0, budgetCharged: 0, attemptsWithoutCount: 0, ceiling: 6 },
  repositories: [{ repository: repo.name, discovered: [job], processed: [] }],
} as unknown as MorningBrief;
const ended = shiftView({ persisted: { ...shiftView().persisted, endedAt: Date.parse(brief.endedAt!), reason: 'deadline' } });
const view = (overrides: Partial<ReportView> = {}): ReportView => ({
  shiftId, ended: true, briefAvailable: true, state: 'ready', generatedAt: '2026-12-20T09:00:01.000Z', error: null, generating: false,
  files: { executive: { bytes: 42_000, pages: 1 }, engineering: { bytes: 131_000, pages: 15 } }, ...overrides,
});
const panel = async () => within(await screen.findByRole('region', { name: 'Report downloads' }));

describe('Report downloads', () => {
  it('links both PDFs through the authenticated API and keeps Markdown and JSON', async () => {
    installApi({ 'GET /api/shifts': () => json([ended]), [`GET /api/shifts/${shiftId}/brief`]: () => json(brief),
      [`GET /api/shifts/${shiftId}/reports`]: () => json(view()) });
    renderAt('/brief');
    const region = await panel();
    expect(await region.findByText('Ready')).toBeInTheDocument();
    expect(region.getByRole('link', { name: /Download Executive Brief/ })).toHaveAttribute('href', `/api/shifts/${shiftId}/reports/executive`);
    expect(region.getByRole('link', { name: /Download Engineering Report/ })).toHaveAttribute('href', `/api/shifts/${shiftId}/reports/engineering`);
    expect(region.getByText('PDF · 15 pages · 128 KB')).toBeInTheDocument();
    expect(region.getByRole('link', { name: /Download Markdown Report/ })).toHaveAttribute('href', `/api/shifts/${shiftId}/brief?format=md`);
    expect(region.getByRole('link', { name: /Download JSON Report/ })).toHaveAttribute('href', `/api/shifts/${shiftId}/brief?download=1`);
    expect(region.getByRole('button', { name: /Regenerate/ })).toBeInTheDocument();
  });

  it('generates missing PDFs on request and shows the new status', async () => {
    let current = view({ state: 'missing', generatedAt: null, files: {} });
    const calls = installApi({ 'GET /api/shifts': () => json([ended]), [`GET /api/shifts/${shiftId}/brief`]: () => json(brief),
      [`GET /api/shifts/${shiftId}/reports`]: () => json(current),
      [`POST /api/shifts/${shiftId}/reports`]: () => { current = view(); return json(current); } });
    renderAt('/brief');
    const region = await panel();
    expect(await region.findByText('Not generated')).toBeInTheDocument();
    expect(region.queryByRole('link', { name: /Download Executive Brief/ })).toBeNull();
    await userEvent.click(region.getByRole('button', { name: /Generate PDFs/ }));
    expect(await region.findByRole('link', { name: /Download Executive Brief/ })).toBeInTheDocument();
    const post = calls.find((call) => call.method === 'POST' && call.path.endsWith('/reports'));
    expect(post?.headers.get('X-Tywin-Console')).toBe('1');
  });

  it('explains a failed generation and still offers the previous PDFs and a retry', async () => {
    installApi({ 'GET /api/shifts': () => json([ended]), [`GET /api/shifts/${shiftId}/brief`]: () => json(brief),
      [`GET /api/shifts/${shiftId}/reports`]: () => json(view({ state: 'failed', error: 'executive_brief_overflow' })),
      [`POST /api/shifts/${shiftId}/reports`]: () => json({ error: 'internal_error' }, 500) });
    renderAt('/brief');
    const region = await panel();
    expect(await region.findByText(/did not fit on one page\. The previous PDFs are still available\./)).toBeInTheDocument();
    expect(region.getByRole('link', { name: /Download Executive Brief/ })).toBeInTheDocument();
    await userEvent.click(region.getByRole('button', { name: /Regenerate/ }));
    expect(await region.findByText(/Could not generate the reports/)).toBeInTheDocument();
  });

  it('marks stale PDFs and offers no generation while a shift is running', async () => {
    installApi({ 'GET /api/shifts': () => json([ended]), [`GET /api/shifts/${shiftId}/brief`]: () => json(brief),
      [`GET /api/shifts/${shiftId}/reports`]: () => json(view({ state: 'stale' })) });
    const first = renderAt('/brief');
    expect(await (await panel()).findByText('Out of date')).toBeInTheDocument();
    first.unmount();
    installApi({ 'GET /api/shifts': () => json([ended]), [`GET /api/shifts/${shiftId}/brief`]: () => json(brief),
      [`GET /api/shifts/${shiftId}/reports`]: () => json(view({ ended: false, state: 'missing', files: {} })) });
    renderAt('/brief');
    const region = await panel();
    expect(await region.findByText(/generated automatically when the shift ends/)).toBeInTheDocument();
    expect(region.queryByRole('button', { name: /Generate|Regenerate/ })).toBeNull();
  });

  it('keeps Markdown and JSON downloads when report status cannot load', async () => {
    installApi({ 'GET /api/shifts': () => json([ended]), [`GET /api/shifts/${shiftId}/brief`]: () => json(brief) });
    renderAt('/brief');
    const region = await panel();
    await waitFor(() => expect(region.getByRole('alert')).toHaveTextContent(/PDF status unavailable/));
    expect(region.getByRole('link', { name: /Download Markdown Report/ })).toBeInTheDocument();
    expect(region.queryByRole('link', { name: /Download Engineering Report/ })).toBeNull();
  });
});
