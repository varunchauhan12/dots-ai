import type { Job, JobDetail } from '../api/types.ts';
import { AgentSuggestCardStack } from './vendor/agent-suggest-card-stack.tsx';

const passed = (results: JobDetail['validation']) => results.reduce((sum, test) => sum + test.total - test.failed - test.pending, 0);
const total = (results: JobDetail['validation']) => results.reduce((sum, test) => sum + test.total, 0);

export function testRatios(detail: Pick<JobDetail, 'baseline' | 'validation'>) {
  return { before: { pass: passed(detail.baseline), total: total(detail.baseline) }, after: { pass: passed(detail.validation), total: total(detail.validation) } };
}

/**
 * Cult UI Agent Suggest Card Stack showing one run's recorded before/after test pass ratios.
 * Decorative SVG: callers provide the accessible description.
 */
export function RepairEvidenceStack({ job, detail, meta, badge = 'Fixed', button = 'Review patch' }: {
  job: Job; detail: Pick<JobDetail, 'baseline' | 'validation'>; meta: string; badge?: string; button?: string;
}) {
  const { before, after } = testRatios(detail);
  const percent = (value: { pass: number; total: number }) => (value.total ? Math.round((value.pass / value.total) * 100) : 0);
  const name = job.repository.split('/')[1] ?? job.repository;
  return (
    <AgentSuggestCardStack className="h-auto w-full" aria-hidden
      headerTitle={`${name} #${job.number}`} headerBadge={badge} headerMeta={meta} rowBadge="tests"
      badgeColor="var(--color-ok)" badgeTextColor="#10201a"
      successColor="color-mix(in oklab, var(--color-ok) 55%, var(--muted))" errorColor="color-mix(in oklab, var(--color-bad) 55%, var(--muted))"
      progressBarBackground="color-mix(in oklab, var(--muted) 90%, var(--color-ok) 10%)"
      suggestions={[
        { id: 'after', title: after.total ? `After · ${after.pass}/${after.total}` : 'After · not run', progress: percent(after), status: after.total && after.pass === after.total ? 'success' : 'mixed', mixedProgress: { success: percent(after), error: after.total ? 100 - percent(after) : 0 } },
        { id: 'before', title: `Before · ${before.pass}/${before.total}`, progress: percent(before), status: 'mixed', mixedProgress: { success: percent(before), error: before.total ? 100 - percent(before) : 0 } },
      ]}
      secondaryTail="baseline" commitButtonText={button} />
  );
}
