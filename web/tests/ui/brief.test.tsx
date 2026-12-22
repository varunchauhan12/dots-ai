import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MorningBrief } from '../../src/api/types.ts';
import { detail, job, repo, shiftId, shiftView } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const brief = {
  schemaVersion: 1, shiftId, startedAt: '2026-12-20T08:00:00.000Z', endedAt: '2026-12-20T09:00:00.000Z', reason: 'deadline',
  timing: { executionMs: 120_000, idleMs: 30_000, downtimeMs: 0 },
  unresolved: [], modelRequests: { observed: 3, budgetCharged: 4, attemptsWithoutCount: 0, ceiling: 12 }, recovery: [],
  repositories: [{ repository: repo.name, discovered: [job], processed: [{ job, attempts: 1, settled: true, outcome: 'repair_validated',
    baseline: detail.baseline, validation: detail.validation, findings: [{ role: 'investigator', artifact: 'x', output: { rootCause: 'Route moved.' } }],
    diff: '../../run/repair.diff' }] }],
} as unknown as MorningBrief;

const ended = shiftView({ persisted: { ...shiftView().persisted, endedAt: Date.parse(brief.endedAt!), reason: 'deadline' } });

describe('Morning Brief', () => {
  it('renders the published brief with evidence and filters by repository on the server', async () => {
    const calls = installApi({
      'GET /api/shifts': () => json([ended]),
      'GET /api/repositories': () => json([repo]),
      [`GET /api/shifts/${shiftId}/brief`]: () => json(brief),
    });
    renderAt('/brief');
    expect(await screen.findByText('Move product list route')).toBeInTheDocument();
    expect(screen.getByText(/Route moved\./)).toBeInTheDocument();
    expect(screen.getByText('14 failing')).toBeInTheDocument();
    expect(screen.getByText('Nothing unresolved')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Repository filter'), 'acme/stockroom');
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/brief') && call.search === '?repository=acme%2Fstockroom')).toBe(true));
    expect(screen.getByRole('link', { name: /Markdown/ })).toHaveAttribute('href', `/api/shifts/${shiftId}/brief?repository=acme%2Fstockroom&format=md`);
  });

  it('lists unique repository choices in locale-aware order', async () => {
    const names = ['acme/stock-room', 'acme/stock_room'];
    const shift = { ...ended, persisted: { ...ended.persisted, config: { ...ended.persisted.config, repositories: [names[0]!] } } };
    installApi({
      'GET /api/shifts': () => json([shift]),
      'GET /api/repositories': () => json(names.map((name, index) => ({ ...repo, name, id: index + 1 }))),
      [`GET /api/shifts/${shiftId}/brief`]: () => json(brief),
    });
    renderAt('/brief');
    await screen.findByRole('option', { name: names[1] });
    const filter = screen.getByLabelText<HTMLSelectElement>('Repository filter');
    expect(Array.from(filter.options, (option) => option.value)).toEqual(['', ...names.sort((left, right) => left.localeCompare(right))]);
  });

  it('keeps authorization-scope skips out of remaining work', async () => {
    const skipped = { ...job, id: 5, number: 30, title: 'Outside the shift scope' };
    const failed = { ...job, id: 6, number: 31, title: 'Needs a human' };
    installApi({
      'GET /api/shifts': () => json([ended]),
      [`GET /api/shifts/${shiftId}/brief`]: () => json({ ...brief, unresolved: [{ job: skipped, outcome: 'pr_not_authorized' }, { job: failed, outcome: 'repair_failed' }] }),
    });
    renderAt('/brief');
    expect(await screen.findByText('Needs a human')).toBeInTheDocument();
    expect(screen.getByText(/1 revision still needs follow-up\. 1 revision was outside this shift's authorization scope\./)).toBeInTheDocument();
    expect(screen.queryByText('Outside the shift scope')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: "Outside this shift's authorization scope (1)" }));
    expect(screen.getByText('Outside the shift scope')).toBeInTheDocument();
  });

  it('explains when the brief has not been published yet', async () => {
    installApi({ 'GET /api/shifts': () => json([shiftView()]), [`GET /api/shifts/${shiftId}/brief`]: () => json({ error: 'artifact_not_found' }, 404) });
    renderAt('/brief');
    expect(await screen.findByText('Brief not published yet')).toBeInTheDocument();
    expect(screen.getByText(/This shift has not ended/)).toBeInTheDocument();
  });
});
