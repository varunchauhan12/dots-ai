import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson } from '../../../src/recovery.ts';
import { job, runId } from './fixture.ts';

const checkpoint = (id: string, workflowRunId: string, superstep: number, done: string[], next: string[]) => ({
  runId, workflowRunId, checkpoint: { id, phase: 'after_superstep', superstep, createdAt: `2026-12-20T09:00:0${superstep}.000Z`,
    completedNodeIds: done, scheduledNodeIds: done, matchedEdgeIds: [], nextNodeIds: next, state: { secret: 'internal-state' } },
});

/** Checkpoint history across an original and a resumed workflow run, plus run events with a recovery. */
export function writeHistory(dir: string) {
  const rows = [checkpoint('cp-1', 'workflow_run_a', 0, ['input'], ['detect']), checkpoint('cp-2', 'workflow_run_b', 1, ['detect'], ['investigate'])];
  writeFileSync(join(dir, 'checkpoints.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n{partial');
  atomicJson(join(dir, 'checkpoint.json'), rows[1]!);
  const context = { jobId: job.id, repositoryId: 7, githubRepository: job.repository, prNumber: 12, baseSha: job.baseSha, headSha: job.headSha };
  const log = (timestamp: string, kind: string, fields: Record<string, unknown>) =>
    appendFileSync(join(dir, 'events.jsonl'), `${JSON.stringify({ timestamp, kind, runId, ...context, ...fields })}\n`);
  log('2026-12-20T09:00:00.000Z', 'workflow.started', { workflowRunId: 'workflow_run_a', nodeId: null });
  log('2026-12-20T09:00:01.000Z', 'run.resuming', { workflowRunId: 'workflow_run_a', checkpointId: 'cp-1' });
  log('2026-12-20T09:00:02.000Z', 'agent.attempt.started', { schemaVersion: 1, role: 'investigator', attempt: 1 });
}
