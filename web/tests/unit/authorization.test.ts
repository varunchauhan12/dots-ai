import { describe, expect, it } from 'vitest';
import type { ExecutionEvent, Job } from '../../src/api/types.ts';
import { validateShiftForm } from '../../src/components/StartShiftDialog.tsx';
import { authorizedPullRequests, revisionCandidates } from '../../src/lib/authorization.ts';
import { categorize, describe as describeEvent } from '../../src/lib/events.ts';

const job = (overrides: Partial<Job>): Job => ({ id: 1, repositoryId: 7, repository: 'acme/a', number: 1, title: 't', baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40), headRepositoryId: 7, status: 'queued', current: true, runId: null, outcome: null, updatedAt: '2026-12-21T00:00:00.000Z', ...overrides });
const event = (kind: string, data: ExecutionEvent['data']): ExecutionEvent => ({ schemaVersion: 1, timestamp: '2026-12-21T00:00:00.000Z', kind,
  shiftId: null, repository: 'acme/a', repositoryId: 7, jobId: 1, prNumber: 1, runId: null, data });
const values = { durationSeconds: '3600', discoverySeconds: '300', jobTimeoutSeconds: '900', maxJobs: '3', maxRetries: '1', maxModelRequests: '12' };

describe('revision authorization', () => {
  const jobs = [job({ number: 2, id: 2 }), job({ number: 1 }), job({ id: 3, number: 3, headRepositoryId: 99 }), job({ id: 4, number: 4, current: false }),
    job({ id: 5, repository: 'acme/b', number: 1 })];

  it('offers current revisions of selected repositories, sorted, and blocks fork heads', () => {
    const candidates = revisionCandidates(jobs, ['acme/a']);
    expect(candidates.map((candidate) => [candidate.key, candidate.blocked])).toEqual([
      ['acme/a#1', null], ['acme/a#2', null], ['acme/a#3', 'untrusted_pr_head'],
    ]);
  });

  it('builds exact entries and never includes blocked or unselected revisions', () => {
    const candidates = revisionCandidates(jobs, ['acme/a']);
    expect(authorizedPullRequests(candidates, new Set(['acme/a#2', 'acme/a#3', 'acme/b#1']))).toEqual([
      { repository: 'acme/a', number: 2, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) },
    ]);
  });

  it('keeps pinned, monitoring-only and unpinned configs distinct', () => {
    const entry = { repository: 'acme/a', number: 1, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
    const other = { ...entry, repository: 'acme/b' };
    const pinned = validateShiftForm(values, ['acme/a'], { mode: 'pinned', pullRequests: [entry, other] });
    expect(pinned.ok && pinned.config.authorizedPullRequests).toEqual([entry]);
    const monitoring = validateShiftForm(values, ['acme/a'], { mode: 'pinned', pullRequests: [] });
    expect(monitoring.ok && monitoring.config.authorizedPullRequests).toEqual([]);
    const unpinned = validateShiftForm(values, ['acme/a'], { mode: 'unpinned' });
    expect(unpinned.ok && unpinned.config).not.toHaveProperty('authorizedPullRequests');
  });
});

describe('revision and SonarQube event formatting', () => {
  it('formats rejected and changed revisions with their SHAs', () => {
    const rejected = event('pr.revision_rejected', { baseSha: 'a'.repeat(40), headSha: 'c'.repeat(40), headRepositoryId: 7, outcome: 'pr_not_authorized' });
    expect(describeEvent(rejected)).toEqual({ text: `Revision not run · not in this shift's authorized list · base aaaaaaaa → head cccccccc`, tone: 'muted' });
    expect(describeEvent(event('pr.revision_rejected', { outcome: 'pr_revision_changed' })).tone).toBe('accent');
    expect(categorize(rejected)).toBe('scheduler');
    expect(describeEvent(event('pr.changed', { baseSha: 'a'.repeat(40), headSha: 'c'.repeat(40), current: 0 })).text)
      .toBe('Pull request revision changed · base aaaaaaaa → head cccccccc · no longer current');
    expect(describeEvent(event('pr.discovered', { baseSha: 'a'.repeat(40), headSha: 'c'.repeat(40) })).text).toContain('head cccccccc');
  });

  it('formats SonarQube baseline and candidate events as results', () => {
    const baseline = event('sonar.baseline.recorded', { status: 'current', gate: 'ERROR', analyzedRevision: 'b'.repeat(40), findingsStatus: 'complete', findingsCount: 2 });
    expect(describeEvent(baseline).text).toBe('SonarQube baseline current · gate ERROR · 2 finding(s)');
    expect(categorize(baseline)).toBe('result');
    expect(describeEvent(event('sonar.candidate.not_analyzed', { status: 'not_analyzed' })).text).toContain('test-verified only');
  });

  it('strips control characters from rejection outcomes', () => {
    expect(describeEvent(event('pr.revision_rejected', { outcome: 'x\u001b[31my' })).text).toBe('Revision not run · x [31my');
  });
});
