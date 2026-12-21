import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson } from '../../../src/recovery.ts';
import { DIFF, job, runId } from './fixture.ts';

const test = (failed: number) => [{ script: 'test', exitCode: failed ? 1 : 0, total: 133, failed, pending: 0, inventory: 'inv-1',
  failures: failed ? ['GET /api/products returns 200'] : [], status: failed ? 'failed' : 'passed' }];

/** A finished, validated run directory in the format written by src/external.ts. */
export function writeRun(root: string) {
  const dir = join(root, '.tywin', runId);
  mkdirSync(dir, { recursive: true });
  atomicJson(join(dir, 'report.json'), { status: 'succeeded', outcome: 'repair_validated', runId, originalWorkflowRunId: 'workflow_run_a',
    repository: '/approved/checkout', revision: 'pr-12', commit: job.headSha, tests: ['test'], baseline: test(14), validation: test(0),
    job: { jobId: 1, prNumber: 12, repositoryId: 7, headSha: job.headSha, baseSha: job.baseSha },
    handoffs: [{ role: 'investigator', artifact: 'handoff-investigator.json' }], diff: 'repair.diff' });
  writeFileSync(join(dir, 'repair.diff'), DIFF);
  atomicJson(join(dir, 'handoff-investigator.json'), { role: 'investigator', attempt: 1, runId,
    output: { rootCause: 'The list route moved to /inventory/products.', evidence: ['404 from GET /api/products'], repairGuidance: 'Restore it.' } });
  return dir;
}
