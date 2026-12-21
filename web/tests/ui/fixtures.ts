/** Contract-typed test data for UI tests. Never imported by application code. */
import type { ExecutionEvent, Job, JobDetail, Repository, ShiftView } from '../../src/api/types.ts';

export const repo: Repository = { id: 7, name: 'acme/stockroom', enabled: true,
  policy: { repository: '/checkout/stockroom', editable: ['backend/src/'], tests: ['test'], install: true, loopback: true } };

export const job: Job = { id: 1, repository: repo.name, repositoryId: 7, number: 12, title: 'Move product list route', baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40), headRepositoryId: 7, status: 'repaired', current: true, runId: 'run-22222222-2222-4222-8222-222222222222',
  outcome: 'repair_validated', updatedAt: new Date().toISOString() };

export const shiftId = 'shift-33333333-3333-4333-8333-333333333333';

export function shiftView(overrides: Partial<ShiftView> = {}): ShiftView {
  const now = Date.now();
  return {
    process: 'not_observed_here', stopRequested: false,
    budget: { modelRequestLimit: 12, charged: 4, observed: 3, remaining: 8, jobLimit: 3, selected: 1 },
    persisted: { id: shiftId, config: { repositories: [repo.name], durationSeconds: 3600, discoverySeconds: 300, jobTimeoutSeconds: 900, maxJobs: 3, maxRetries: 1, maxModelRequests: 12 },
      startedAt: now - 600_000, deadline: now + 3_000_000, nextDiscovery: now, lastSeen: now - 5_000, phase: 'executing',
      executionMs: 400_000, idleMs: 150_000, downtimeMs: 0, reservedRequests: 4, observedRequests: 3, unobservedAttempts: 0,
      jobs: [{ job, attempts: 1, settled: false }], discovered: [job] },
    ...overrides,
  };
}

export const event = (kind: string, data: ExecutionEvent['data'] = {}): ExecutionEvent => ({
  schemaVersion: 1, timestamp: new Date().toISOString(), kind, shiftId, repository: repo.name, repositoryId: 7, jobId: 1, prNumber: 12, runId: job.runId, data,
});

export const detail: JobDetail = {
  job, diffAvailable: true,
  report: null,
  findings: [
    { role: 'investigator', attempt: 1, output: { rootCause: 'The list route moved to /inventory/products.', evidence: ['404 from GET /api/products'], repairGuidance: 'Restore /products.' } },
    { role: 'reviewer', attempt: 1, output: { verdict: 'approve', findings: ['Minimal, contained change.'] } },
  ],
  baseline: [{ script: 'test', exitCode: 1, total: 133, failed: 14, pending: 0, inventory: 'inv', failures: ['GET /api/products > returns every product'], status: 'failed' }],
  validation: [{ script: 'test', exitCode: 0, total: 133, failed: 0, pending: 0, inventory: 'inv', failures: [], status: 'passed' }],
};

export const DIFF = "diff --git a/backend/src/routes/products.ts b/backend/src/routes/products.ts\n--- a/backend/src/routes/products.ts\n+++ b/backend/src/routes/products.ts\n@@ -18,1 +18,1 @@\n-  router.get('/inventory/products', handler);\n+  router.get('/products', handler);\n";
