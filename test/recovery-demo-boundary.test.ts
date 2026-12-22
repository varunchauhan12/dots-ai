import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentWorkflowStreamEvent } from '@future-agi/omega-core';
import { afterEach, expect, test } from 'vitest';
import { investigationBoundary } from '../src/recovery-demo-boundary.ts';
import { atomicJson } from '../src/recovery.ts';

const runId = 'run-11111111-1111-4111-8111-111111111111';
const workflowRunId = 'workflow-1';
const checkpoint = { id: 'checkpoint-1', phase: 'after_superstep' as const, superstep: 1, createdAt: '2026-12-22T12:00:00.000Z',
  completedNodeIds: ['detect', 'investigate'], nextNodeIds: ['repair'], scheduledNodeIds: ['investigate'], matchedEdgeIds: [], state: {} };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tywin-boundary-test-'));
  roots.push(root);
  const dir = join(root, '.tywin', runId);
  mkdirSync(dir, { recursive: true });
  const save = (overrides = {}) => atomicJson(join(dir, 'checkpoint.json'), { runId, workflowRunId, checkpoint, ...overrides });
  const handoff = (overrides = {}) => atomicJson(join(dir, 'handoff-investigator.json'), { runId, role: 'investigator', attempt: 1, ...overrides });
  const event = (overrides: Partial<AgentWorkflowStreamEvent> = {}): AgentWorkflowStreamEvent => ({
    kind: 'workflow.checkpointed', timestamp: checkpoint.createdAt, workflowId: 'workflow', traceId: 'trace', workflowRunId, checkpoint, ...overrides,
  });
  return { root, save, handoff, event };
}

test('holds only after the Investigator handoff and the exact persisted checkpoint', () => {
  const { root, save, handoff, event } = fixture();
  expect(investigationBoundary(root, runId, event({ kind: 'workflow.step.finished' }))).toBeUndefined();
  expect(investigationBoundary(root, runId, event({ checkpoint: { ...checkpoint, nextNodeIds: ['review'] } }))).toBeUndefined();
  save();
  expect(investigationBoundary(root, runId, event())).toBeUndefined();
  handoff();
  const boundary = { runId, workflowRunId, checkpointId: checkpoint.id, createdAt: checkpoint.createdAt, completed: ['detect', 'investigate'], next: ['repair'] };
  expect(investigationBoundary(root, runId, event())).toEqual(boundary);
  expect(investigationBoundary(root, runId)).toEqual(boundary);
});

test('refuses a mismatched handoff, replaced checkpoint, or run already past the boundary', () => {
  const { root, save, handoff, event } = fixture();
  expect(() => investigationBoundary(root, 'invalid')).toThrow('invalid_run_id');
  handoff({ attempt: 2 });
  expect(() => investigationBoundary(root, runId)).toThrow('invalid_investigator_handoff');
  handoff();
  save();
  expect(() => investigationBoundary(root, runId, event({ workflowRunId: 'other' }))).toThrow('not_at_investigation_boundary');
  expect(() => investigationBoundary(root, runId, event({ checkpoint: { ...checkpoint, id: 'other' } }))).toThrow('not_at_investigation_boundary');
  for (const overrides of [
    { runId: 'other' }, { terminal: { status: 'succeeded' } },
    { checkpoint: { ...checkpoint, completedNodeIds: ['detect'] } },
    { checkpoint: { ...checkpoint, completedNodeIds: ['detect', 'investigate', 'repair'] } },
    { checkpoint: { ...checkpoint, nextNodeIds: ['repair', 'review'] } },
    { checkpoint: { ...checkpoint, nextNodeIds: ['review'] } },
  ]) {
    save(overrides);
    expect(() => investigationBoundary(root, runId)).toThrow('not_at_investigation_boundary');
  }
});
