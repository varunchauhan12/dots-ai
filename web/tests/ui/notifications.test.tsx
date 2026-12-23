import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { JobDetail, MorningBrief, NotificationChannelStatus, ShiftNotificationView, SonarEvidence, SonarVerification } from '../../src/api/types.ts';
import { detail, job, repo, shiftId, shiftView } from './fixtures.ts';
import { installApi, json, renderAt } from './harness.tsx';

const discord = (overrides: Partial<NotificationChannelStatus> = {}): NotificationChannelStatus => ({
  channel: 'discord', configured: true, valid: true, destination: 'Discord webhook ••••5678', includesRepositories: false, maxAttempts: 3, ...overrides,
});

function evidence(status: SonarEvidence['status'], overrides: Partial<SonarEvidence> = {}): SonarEvidence {
  return { project: { projectKey: 'acme_stockroom', branch: 'main' }, status, expectedRevision: 'b'.repeat(40),
    analyzedRevision: status === 'current' ? 'b'.repeat(40) : status === 'stale' ? 'c'.repeat(40) : null, analysisId: status === 'unavailable' ? null : 'AX1',
    analyzedAt: status === 'unavailable' ? null : '2026-12-20T07:00:00.000Z', gate: status === 'unavailable' ? null : 'OK',
    findingsStatus: status === 'current' ? 'available' : 'not_applicable',
    findings: status === 'current' ? [{ rule: 'typescript:S1854', path: 'backend/src/routes/products.ts', line: 18, message: 'Remove this useless assignment.' }] : [],
    ...overrides };
}
const verification = (baseline: SonarEvidence, candidate: SonarVerification['candidate'] = 'not_analyzed'): SonarVerification =>
  ({ baseline, candidate, testVerified: candidate === 'not_analyzed', qualityGateVerified: false });

const withReport = (sonar?: SonarVerification): JobDetail => ({ ...detail,
  report: { status: 'succeeded', outcome: 'repair_validated', runId: job.runId, revision: 'main', commit: job.headSha, tests: ['test'], handoffs: [],
    baseline: detail.baseline, validation: detail.validation, diff: 'repair.diff', ...(sonar ? { sonar } : {}) } as unknown as JobDetail['report'] });

const ended = shiftView({ persisted: { ...shiftView().persisted, endedAt: Date.parse('2026-12-20T09:00:00.000Z'), reason: 'duration_elapsed' } });
const brief = (sonar?: SonarVerification) => ({
  schemaVersion: 1, shiftId, startedAt: '2026-12-20T08:00:00.000Z', endedAt: '2026-12-20T09:00:00.000Z', reason: 'duration_elapsed',
  timing: { executionMs: 120_000, idleMs: 30_000, downtimeMs: 0 }, unresolved: [], recovery: [],
  modelRequests: { observed: 3, budgetCharged: 4, attemptsWithoutCount: 0, ceiling: 12 },
  repositories: [{ repository: repo.name, discovered: [job], processed: [{ job, attempts: 1, settled: true, outcome: 'repair_validated',
    baseline: detail.baseline, validation: detail.validation, findings: [], diff: '../../run/repair.diff', ...(sonar ? { sonar } : {}) }] }],
}) as unknown as MorningBrief;

function briefApi(view: ShiftNotificationView, sonar?: SonarVerification) {
  return installApi({
    'GET /api/shifts': () => json([ended]),
    'GET /api/repositories': () => json([repo]),
    'GET /api/notifications': () => json([discord()]),
    [`GET /api/shifts/${shiftId}/brief`]: () => json(brief(sonar)),
    [`GET /api/shifts/${shiftId}/notifications`]: () => json(view),
  });
}
const delivered: ShiftNotificationView = { shiftId, eligible: true, enrolledAt: '2026-12-20T08:00:00.000Z', skipped: null, deliveries: [{
  channel: 'discord', destination: 'Discord webhook ••••5678', status: 'delivered', briefDigest: 'f'.repeat(64), messageId: '987654321098765432',
  deliveredAt: '2026-12-20T09:00:02.000Z', updatedAt: '2026-12-20T09:00:02.000Z',
  attempts: [{ at: '2026-12-20T09:00:00.000Z', outcome: 'rate_limited', httpStatus: 429 }, { at: '2026-12-20T09:00:02.000Z', outcome: 'delivered', httpStatus: 200 }] }] };

describe('Settings notifications', () => {
  it('shows configuration status without any destination control', async () => {
    installApi({ 'GET /api/notifications': () => json([discord({ includesRepositories: true })]) });
    renderAt('/settings');
    const panel = (await screen.findByText('Morning brief notifications')).closest('section')!;
    expect(within(panel).getByText('Configured')).toBeInTheDocument();
    expect(within(panel).getByText('Discord webhook ••••5678')).toBeInTheDocument();
    expect(within(panel).getByText('Sent (explicitly authorized)')).toBeInTheDocument();
    expect(within(panel).getByText(/never contains PR titles/)).toBeInTheDocument();
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(within(panel).queryByRole('button', { name: /send|resend|test/i })).toBeNull();
  });

  it('distinguishes an invalid destination from an unconfigured one', async () => {
    installApi({ 'GET /api/notifications': () => json([discord({ valid: false, destination: null })]) });
    renderAt('/settings');
    expect(await screen.findByText('Invalid destination')).toBeInTheDocument();
    expect(screen.getByText(/rejected the configured webhook URL/)).toBeInTheDocument();
  });
});

describe('Morning Brief delivery', () => {
  it('shows the recorded delivery and every attempt', async () => {
    briefApi(delivered);
    renderAt('/brief');
    const panel = (await screen.findByText('Notification delivery')).closest('section')!;
    expect(await within(panel).findByText('Delivered at')).toBeInTheDocument();
    expect(within(panel).getAllByText('Delivered')).toHaveLength(2); // Status badge and the final attempt.
    expect(within(panel).getByText('987654321098765432')).toBeInTheDocument();
    expect(within(panel).getByText('Rate limited (not delivered)')).toBeInTheDocument();
    expect(within(panel).getByText('2 of 3')).toBeInTheDocument();
  });

  it('explains an ambiguous delivery without offering a resend', async () => {
    briefApi({ ...delivered, deliveries: [{ ...delivered.deliveries[0]!, status: 'ambiguous', messageId: null, deliveredAt: null,
      attempts: [{ at: '2026-12-20T09:00:00.000Z', outcome: 'server_error_ambiguous', httpStatus: 503 }] }] });
    renderAt('/brief');
    const panel = (await screen.findByText('Notification delivery')).closest('section')!;
    expect(await within(panel).findByText('Ambiguous')).toBeInTheDocument();
    expect(within(panel).getByText(/may or may not have posted/)).toBeInTheDocument();
    expect(within(panel).getByText('Server error (ambiguous)')).toBeInTheDocument();
    // The information tooltip is keyboard-accessible; there are still no delivery actions.
    expect(within(panel).getAllByRole('button')).toEqual([within(panel).getByRole('button', { name: 'More information' })]);
  });

  it('separates historical shifts from shifts with no destination', async () => {
    briefApi({ shiftId, eligible: false, enrolledAt: null, deliveries: [], skipped: null });
    const view = renderAt('/brief');
    expect(await screen.findByText('Not eligible for notification')).toBeInTheDocument();
    view.unmount();

    briefApi({ shiftId, eligible: true, enrolledAt: '2026-12-20T08:00:00.000Z', deliveries: [], skipped: { reason: 'not_configured', at: '2026-12-20T09:00:00.000Z' } });
    renderAt('/brief');
    expect(await screen.findByText('No destination configured')).toBeInTheDocument();
  });
});

describe('SonarQube evidence', () => {
  it('keeps baseline analysis separate from repaired-candidate verification on Repair Review', async () => {
    installApi({ 'GET /api/jobs/1': () => json(withReport(verification(evidence('current')))), 'GET /api/jobs/1/diff': () => new Response('') });
    renderAt('/repairs/1');
    const panel = (await screen.findByText('SonarQube evidence')).closest('section')!;
    expect(within(panel).getByText('Baseline analysis', { selector: 'span' })).toBeInTheDocument();
    expect(within(panel).getByText('Gate OK')).toBeInTheDocument();
    expect(within(panel).getByText('backend/src/routes/products.ts:18')).toBeInTheDocument();
    expect(within(panel).getByText('Repaired candidate: not analyzed')).toBeInTheDocument();
    expect(within(panel).getByText('Not quality-gate verified')).toBeInTheDocument();
    expect(within(panel).getByText(/baseline gate above does not certify the repair/)).toBeInTheDocument();
  });

  it.each([
    ['stale', 'Stale analysis', /latest analysis is for cccccccc/],
    ['unavailable', 'Analysis unavailable', /No quality result is available/],
    ['unknown', 'Analysis revision unknown', /cannot be matched/],
  ] as const)('labels %s analysis and never shows its findings or a current gate', async (status, label, explanation) => {
    installApi({ 'GET /api/jobs/1': () => json(withReport(verification(evidence(status)))), 'GET /api/jobs/1/diff': () => new Response('') });
    renderAt('/repairs/1');
    const panel = (await screen.findByText('SonarQube evidence')).closest('section')!;
    expect(within(panel).getByText(label)).toBeInTheDocument();
    expect(within(panel).getByText(explanation)).toBeInTheDocument();
    expect(within(panel).queryByText('Gate OK')).toBeNull();
    expect(within(panel).queryByText(/Unresolved findings/)).toBeNull();
  });

  it('shows no SonarQube section or badge when the repository has no SonarQube project', async () => {
    installApi({ 'GET /api/jobs/1': () => json(withReport()), 'GET /api/jobs/1/diff': () => new Response('') });
    renderAt('/repairs/1');
    expect(await screen.findByText('Verdict: approve')).toBeInTheDocument();
    expect(screen.queryByText('SonarQube evidence')).toBeNull();
    expect(screen.queryByText('Candidate SonarQube')).toBeNull();
    expect(screen.queryByText(/SonarQube was not configured/)).toBeNull();
    expect(screen.getByText('Local validation')).toBeInTheDocument();
  });

  it('summarizes evidence in the Morning Brief', async () => {
    briefApi(delivered, verification(evidence('stale')));
    renderAt('/brief');
    const panel = (await screen.findByText('SonarQube evidence', { selector: 'h2, h3, div' })).closest('section')!;
    expect(panel.textContent).toContain('1 repaired candidate not analyzed by SonarQube.');
    expect(panel.textContent).toContain('No current baseline has a recorded gate.');
    expect(panel.textContent).toMatch(/Stale analysis1/);
    expect(screen.getAllByText('Stale analysis').length).toBeGreaterThan(0);
  });

  it('shows the configured project and the latest recorded evidence on Repositories', async () => {
    const configured = { ...repo, policy: { ...repo.policy, sonar: { projectKey: 'acme_stockroom', branch: 'main' } } };
    installApi({ 'GET /api/repositories': () => json([configured]), 'GET /api/jobs': () => json([job]),
      'GET /api/jobs/1': () => json(withReport(verification(evidence('current', { gate: 'ERROR' })))) });
    renderAt('/repositories');
    await userEvent.click(await screen.findByRole('button', { name: 'Details' }));
    expect(await screen.findByText('Latest SonarQube evidence')).toBeInTheDocument();
    expect(await screen.findByText('Gate ERROR')).toBeInTheDocument();
    expect(screen.getByText('Repaired candidate: not analyzed')).toBeInTheDocument();
    expect(screen.getAllByText('acme_stockroom').length).toBeGreaterThan(0);
  });
});
