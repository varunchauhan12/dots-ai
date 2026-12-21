/**
 * Shift status as the console presents it. The key rule from docs/local-api.md:
 * `process: "not_observed_here"` is NOT evidence of an interruption. Only recorded recovery
 * events (or a recorded `interrupted` job status) count as interruption evidence.
 */
import type { ExecutionEvent, ShiftView } from '../api/types.ts';

export type ShiftCondition = 'running' | 'stopping' | 'unobserved' | 'ended';

export interface ShiftSummary {
  condition: ShiftCondition;
  label: string;
  detail: string;
  canStop: boolean;
  canResume: boolean;
  /** Recorded job interruptions and indeterminate settlements. */
  interruptions: number;
  /** Recorded shift/job recoveries and run resumptions. */
  recoveries: number;
}

export function recoveryCounts(events: readonly ExecutionEvent[] | null | undefined) {
  let interruptions = 0;
  let recoveries = 0;
  for (const event of events ?? []) {
    if (event.kind === 'job.interrupted') interruptions++;
    else if (event.kind === 'job.settled' && String(event.data.outcome ?? '').endsWith('_indeterminate')) interruptions++;
    else if (event.kind === 'shift.recovered' || event.kind === 'job.recovered' || event.kind === 'run.resuming') recoveries++;
  }
  return { interruptions, recoveries };
}

export function summarizeShift(view: ShiftView, recovery?: readonly ExecutionEvent[] | null): ShiftSummary {
  const { persisted } = view;
  const { interruptions, recoveries } = recoveryCounts(recovery);
  const evidence = interruptions + recoveries > 0
    ? `Recorded evidence: ${interruptions} interruption${interruptions === 1 ? '' : 's'}, ${recoveries} recover${recoveries === 1 ? 'y' : 'ies'}.`
    : 'No interruption has been recorded for this shift.';

  if (persisted.endedAt !== undefined) {
    return { condition: 'ended', label: 'Ended', detail: `Reason: ${persisted.reason ?? 'not recorded'}. ${evidence}`,
      canStop: false, canResume: false, interruptions, recoveries };
  }
  if (view.process === 'running_here') {
    return view.stopRequested
      ? { condition: 'stopping', label: 'Stop requested', detail: 'The shift stops cooperatively after its in-flight step. Commands already running are not killed.',
        canStop: false, canResume: false, interruptions, recoveries }
      : { condition: 'running', label: 'Running', detail: `Running in this API server. ${evidence}`,
        canStop: true, canResume: false, interruptions, recoveries };
  }
  return {
    condition: 'unobserved',
    label: 'Not running in this server',
    detail: `This API server has not observed a process for this unfinished shift. Another local process may own the scheduler lock, or the shift may have stopped without finishing. ${evidence}`,
    canStop: !view.stopRequested,
    canResume: true,
    interruptions,
    recoveries,
  };
}

export function shiftTitle(view: ShiftView): string {
  const repos = view.persisted.config.repositories;
  return repos.length === 1 ? repos[0]! : `${repos.length} repositories`;
}
