import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CheckpointView } from '../../src/api/types.ts';
import { event, job, shiftId, shiftView } from './fixtures.ts';
import { installApi, json, renderAt, sse } from './harness.tsx';

const checkpoint = (id: string, workflowRunId: string, superstep: number, done: string[], next: string[]): CheckpointView => ({
  runId: job.runId!, workflowRunId,
  checkpoint: { id, phase: 'after_superstep', superstep, createdAt: `2026-12-20T09:00:0${superstep}.000Z`, completedNodeIds: done, nextNodeIds: next },
});

describe('Time Machine', () => {
  it('shows checkpoint history across a resumed run and the recorded recovery', async () => {
    installApi({
      'GET /api/jobs': () => json([job]),
      'GET /api/shifts': () => json([shiftView()]),
      'GET /api/jobs/1/checkpoints': () => json([checkpoint('cp-1', 'workflow_run_a', 0, ['input'], ['detect']), checkpoint('cp-2', 'workflow_run_b', 1, ['detect'], ['investigate'])]),
      'GET /api/jobs/1/recovery': () => json([event('run.resuming', { checkpointId: 'workflow_checkpoint_1234abcd' })]),
      [`GET /api/shifts/${shiftId}/recovery`]: () => json([]),
    });
    renderAt('/time-machine?job=1');
    expect(await screen.findByText('Original workflow run')).toBeInTheDocument();
    expect(screen.getByText('Resumed workflow run 1')).toBeInTheDocument();
    expect(await screen.findByText('Resuming from checkpoint 1234abcd')).toBeInTheDocument();
    expect(screen.getByText('No interruptions recorded')).toBeInTheDocument(); // the shift log has none
    await userEvent.click(screen.getByRole('button', { name: /Superstep 0/ }));
    expect(screen.getByRole('heading', { name: 'Superstep 0' })).toBeInTheDocument();
  });
});

describe('Agent Activity', () => {
  it('filters event categories and reports a job without a run log', async () => {
    installApi({
      'GET /api/shifts': () => json([shiftView()]),
      'GET /api/jobs': () => json([job]),
      [`GET /api/shifts/${shiftId}/events`]: () => sse([
        { id: 10, event: event('shift.started') },
        { id: 20, event: event('workflow.checkpointed', { checkpointId: 'cp', phase: 'after_superstep' }) },
      ]),
      'GET /api/jobs/1/events': () => json({ error: 'artifact_not_found' }, 404),
    });
    renderAt('/activity');
    const terminal = await screen.findByTestId('event-terminal');
    await waitFor(() => expect(terminal.textContent).toContain('Checkpoint cp'));
    await userEvent.click(screen.getByRole('button', { name: /Checkpoint 1/ }));
    await waitFor(() => expect(screen.getByTestId('event-terminal').textContent).not.toContain('Checkpoint cp'));
    expect(screen.getByTestId('event-terminal').textContent).toContain('Shift started');

    await userEvent.click(screen.getByRole('button', { name: 'Job run' }));
    expect(await screen.findByText('No event log yet')).toBeInTheDocument();
  });
});
