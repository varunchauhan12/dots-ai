import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentWorkflowStreamEvent } from '@future-agi/omega-core';
import { readJson, validRunId } from './recovery.ts';
import type { SavedCheckpoint } from './recovery.ts';

export type InvestigationBoundary = {
  runId: string;
  workflowRunId: string;
  checkpointId: string;
  createdAt: SavedCheckpoint['checkpoint']['createdAt'];
  completed: string[];
  next: string[];
};

/** Use only the awaited onEvent hook, after the checkpoint and its event have been written. */
export function investigationBoundary(root: string, runId: string, event?: AgentWorkflowStreamEvent): InvestigationBoundary | undefined {
  if (event && (event.kind !== 'workflow.checkpointed' || !event.checkpoint?.nextNodeIds.includes('repair'))) return;
  if (!validRunId(runId)) throw new Error('invalid_run_id');
  const directory = join(root, '.tywin', runId);
  const handoff = join(directory, 'handoff-investigator.json');
  if (event && !existsSync(handoff)) return; // Already-passing baselines run the node without calling a specialist.
  const result = readJson<{ runId: string; role: string; attempt: number }>(handoff);
  if (result.runId !== runId || result.role !== 'investigator' || result.attempt !== 1) throw new Error('invalid_investigator_handoff');
  const saved = readJson<SavedCheckpoint>(join(directory, 'checkpoint.json'));
  const { checkpoint, workflowRunId } = saved;
  if (saved.runId !== runId || saved.terminal || !checkpoint.completedNodeIds.includes('investigate') ||
      checkpoint.completedNodeIds.includes('repair') || checkpoint.nextNodeIds.length !== 1 || checkpoint.nextNodeIds[0] !== 'repair' ||
      (event && (checkpoint.id !== event.checkpoint?.id || workflowRunId !== event.workflowRunId))) {
    throw new Error('not_at_investigation_boundary');
  }
  return { runId, workflowRunId, checkpointId: checkpoint.id, createdAt: checkpoint.createdAt,
    completed: [...checkpoint.completedNodeIds], next: [...checkpoint.nextNodeIds] };
}
