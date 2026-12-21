/**
 * Writes real Tywin artifacts (formats from src/recovery.ts, src/shift-state.ts and
 * src/shift-brief.ts) into a temporary root, and serves the real createApi() over HTTP.
 * Test data only: the live console never fabricates any of this.
 */
import type { Job, Repository } from '../../../src/queue-contract.ts';

export const runId = 'run-22222222-2222-4222-8222-222222222222';
export const shiftId = 'shift-33333333-3333-4333-8333-333333333333';
export const repository: Repository = { id: 7, name: 'acme/stockroom', enabled: true,
  policy: { repository: '/approved/checkout', editable: ['backend/src/'], tests: ['test'], install: true, loopback: true } };
export const job: Job = { id: 1, repository: repository.name, repositoryId: 7, number: 12, title: 'Move product list route', baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40), headRepositoryId: 7, status: 'repaired', current: true, runId, outcome: 'repair_validated', updatedAt: '2026-12-20T09:00:00.000Z' };

export const DIFF = "diff --git a/backend/src/routes/products.ts b/backend/src/routes/products.ts\n--- a/backend/src/routes/products.ts\n+++ b/backend/src/routes/products.ts\n@@ -1,1 +1,1 @@\n-  router.get('/inventory/products')\n+  router.get('/products')\n";

export function shiftEvent(kind: string, data: Record<string, unknown> = {}, withJob = false) {
  return JSON.stringify({ schemaVersion: 1, id: `e-${Math.random()}`, timestamp: new Date().toISOString(), shiftId, kind,
    repository: withJob ? job.repository : null, repositoryId: withJob ? 7 : null, jobId: withJob ? 1 : null,
    prNumber: withJob ? 12 : null, runId: withJob ? runId : null, data }) + '\n';
}
