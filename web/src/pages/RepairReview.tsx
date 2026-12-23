import { ArrowLeft, FileDiff, History, Radio } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client.ts';
import type { JobDetail } from '../api/types.ts';
import { JobTable } from '../components/JobTable.tsx';
import { DiffViewer, Findings, TestComparison } from '../components/review.tsx';
import { PublicationPanel } from '../components/publication.tsx';
import { SonarEvidencePanel } from '../components/sonar.tsx';
import { RepairEvidenceStack, testRatios } from '../components/RepairStack.tsx';
import { Badge, Disclosure, EmptyState, ErrorState, JobStatusBadge, KeyValue, LoadingBlock, Mono, PageHeader, Panel, PanelHeader, Tip, cx } from '../components/ui.tsx';
import { useResource } from '../hooks/useResource.ts';
import { dateTime, humanize, shortId, shortSha } from '../lib/format.ts';

function diffExplanation(detail: JobDetail): string {
  const { job, report } = detail;
  if (!job.runId) return 'This job has not started a run yet.';
  if (job.status === 'repaired' && !job.current) return 'A newer revision of this pull request exists, so this patch is no longer served. Review the current revision instead.';
  if (report?.outcome === 'already_passing' || job.status === 'healthy') return 'The baseline tests already passed, so no repair was needed.';
  if (job.status === 'rejected') return 'The reviewer rejected the proposed patch, so there is no verified diff.';
  if (job.status === 'running' || job.status === 'queued') return 'The run is still in progress. A diff is served only after validation passes.';
  return 'No validated repair exists for this run. Diffs are served only for current, repaired jobs whose report matches the revision.';
}

function JobPicker() {
  const jobs = useResource('jobs:all', () => api.jobs(), { intervalMs: 15_000 });
  const withRuns = (jobs.data ?? []).filter((job) => job.runId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <div>
      <PageHeader title="Repair Review" description="Inspect a run's evidence: before and after test results, each specialist's handoff, and the verified, unapplied patch." />
      <Panel>
        <PanelHeader title="Jobs with runs" subtitle="Select a job to review its evidence" />
        {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} />
          : jobs.loading ? <LoadingBlock rows={5} />
          : withRuns.length === 0 ? <EmptyState icon={<FileDiff className="size-5" />} title="No runs yet">Jobs appear here once the queue has started a repair run.</EmptyState>
          : <JobTable jobs={withRuns} />}
      </Panel>
    </div>
  );
}

export function RepairReview() {
  const { jobId } = useParams();
  const id = jobId && /^\d+$/.test(jobId) ? Number(jobId) : null;
  const detail = useResource(id ? `job:${id}` : null, () => api.job(id!), { intervalMs: 10_000 });
  const diffAvailable = detail.data?.diffAvailable === true;
  const diff = useResource(id && diffAvailable ? `diff:${id}:${detail.data?.job.runId}` : null, () => api.jobDiff(id!));

  if (!jobId) return <JobPicker />;
  if (id === null) return <Panel><EmptyState title="Invalid job ID">Job IDs are positive integers.</EmptyState></Panel>;

  const back = <Link to="/repairs" className="mb-4 inline-flex items-center gap-1.5 text-xs text-ink-3 hover:text-ink"><ArrowLeft className="size-3.5" /> All runs</Link>;
  if (detail.error && !detail.data) return <div>{back}<Panel><ErrorState error={detail.error} onRetry={detail.reload} /></Panel></div>;
  if (!detail.data) return <div>{back}<Panel><LoadingBlock rows={6} label="Loading job" /></Panel></div>;

  const { job, report, findings, baseline, validation } = detail.data;
  return (
    <div>
      {back}
      <PageHeader
        title={job.title}
        description={<span className="flex flex-wrap items-center gap-2"><Mono className="text-ink-2">{job.repository}#{job.number}</Mono><JobStatusBadge status={job.status} />
          {!job.current && <Badge tone="muted">Historical revision</Badge>}{job.outcome && <span className="text-ink-3">{humanize(job.outcome)}</span>}</span>}
        actions={<>
          <Link to={`/time-machine?job=${job.id}`} className={LINK_BUTTON}><History className="size-3.5" /> Time Machine</Link>
          {job.runId && <Link to={`/activity?job=${job.id}`} className={LINK_BUTTON}><Radio className="size-3.5" /> Run events</Link>}
        </>}
      />

      <VerificationBoundary detail={detail.data} />

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-5">
          <Panel>
            <PanelHeader title="Test results" info="Policy test scripts, run on the original revision and again on the patched copy. Exact test names and stack traces are as recorded." />
            <TestComparison baseline={baseline} validation={validation} />
          </Panel>
          <Panel>
            <PanelHeader title="Verified diff" info="The exact patch that passed validation. The repair workflow never applies or publishes it." />
            {!diffAvailable ? <EmptyState icon={<FileDiff className="size-5" />} title="No verified diff">{diffExplanation(detail.data)}</EmptyState>
              : diff.error ? <ErrorState error={diff.error} onRetry={diff.reload} compact />
              : diff.data === undefined ? <LoadingBlock rows={6} label="Loading diff" />
              : <DiffViewer patch={diff.data} downloadHref={`/api/jobs/${job.id}/diff`} />}
          </Panel>
          <Panel>
            <PanelHeader title="Agent findings" info="Structured handoffs from each Tirion specialist. Model output is untrusted and shown as text." />
            <Findings findings={findings} />
          </Panel>
          {report?.sonar && (
            <Panel>
              <PanelHeader title="SonarQube evidence" info="Optional baseline analysis of the pull request head, from the repository's own SonarQube project. Tywin does not re-scan the repaired candidate, so this is not part of local validation." />
              <SonarEvidencePanel verification={report.sonar} />
            </Panel>
          )}
          <Panel id="publication">
            <PanelHeader title="Publication and merge" info="Human-approved GitHub writes, bound to the exact revision and patch. Separate from local validation, and read-only in this console." />
            <PublicationPanel job={job} patch={diffAvailable ? diff.data : undefined} />
          </Panel>
        </div>

        <div className="space-y-5 xl:sticky xl:top-20">
          {validation.length > 0 && (
            <Panel className="pt-3">
              <div aria-label={`Tests passing: ${testRatios(detail.data).before.pass}/${testRatios(detail.data).before.total} before, ${testRatios(detail.data).after.pass}/${testRatios(detail.data).after.total} after`} role="img" className="px-2">
                <RepairEvidenceStack job={job} detail={detail.data} meta={humanize(job.outcome) || job.status}
                  badge={job.status === 'repaired' ? 'Fixed' : humanize(job.status)} button={diffAvailable ? 'Verified patch' : 'No patch'} />
              </div>
            </Panel>
          )}
          <Panel>
            <PanelHeader title="Run" />
            <div className="space-y-5 px-5 pb-5">
              <KeyValue items={[
                ['Job', <Mono>{job.id}</Mono>],
                ['Run', <Mono title={job.runId ?? undefined}>{shortId(job.runId)}</Mono>],
                ['Base', <Mono title={job.baseSha}>{shortSha(job.baseSha)}</Mono>],
                ['Head', <Mono title={job.headSha}>{shortSha(job.headSha)}</Mono>],
                ['Updated', dateTime(job.updatedAt)],
                ['Report', report ? `${report.status} · ${humanize(report.outcome)}` : 'Not available'],
              ]} />
              {report && (
                <Disclosure summary="Report details">
                  <KeyValue items={[
                    ['Revision', <Mono>{report.revision}</Mono>],
                    ['Tests', <Mono>{report.tests.join(', ')}</Mono>],
                    ['Handoffs', report.handoffs.map((handoff) => handoff.role).join(', ') || 'None'],
                    ...(report.originalWorkflowRunId ? [['Workflow run', <Mono title={report.originalWorkflowRunId}>{shortId(report.originalWorkflowRunId)}</Mono>] as [string, React.ReactNode]] : []),
                    ...('modelLimits' in report && report.modelLimits ? [['Model limits', `${report.modelLimits.attemptsPerRole}×${report.modelLimits.requestsPerAttempt} req, ${report.modelLimits.timeoutSeconds}s`] as [string, string]] : []),
                  ]} />
                </Disclosure>
              )}
              {!report && job.runId && <p className="text-xs leading-relaxed text-ink-3">The structured report is not available. It is written when the run finishes and must match this job's revision.</p>}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

const LINK_BUTTON = 'inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-[13px] text-ink transition-colors hover:border-line-strong hover:bg-hover';

type Step = { label: string; value: string; tone: 'ok' | 'bad' | 'muted' | 'gold'; hint: string };

/** What was verified locally, and what is separate: candidate SonarQube, publication and merge. */
function VerificationBoundary({ detail }: { detail: JobDetail }) {
  const { validation, findings, report } = detail;
  const failedAfter = validation.reduce((sum, test) => sum + test.failed, 0);
  const verdict = [...findings].reverse().find((finding) => finding.role === 'reviewer')?.output as { verdict?: string } | undefined;
  const local: Step[] = [
    validation.length === 0 ? { label: 'Local validation', value: 'Not run', tone: 'muted', hint: 'No validation run is recorded for this revision.' }
      : failedAfter === 0 ? { label: 'Local validation', value: 'Passed', tone: 'ok', hint: "The repository's original test suite passed on the patched copy in the sandbox, with an unchanged test inventory. This is test validation, not a SonarQube quality gate." }
      : { label: 'Local validation', value: `${failedAfter} failing`, tone: 'bad', hint: 'Tests still fail after the patch.' },
    !verdict ? { label: 'Reviewer', value: 'No verdict', tone: 'muted', hint: 'The reviewer did not run for this revision.' }
      : { label: 'Reviewer', value: verdict.verdict === 'approve' ? 'Approved' : humanize(verdict.verdict ?? 'unknown'), tone: verdict.verdict === 'approve' ? 'ok' : 'bad', hint: 'Verdict of the Tirion reviewer on the proposed patch.' },
  ];
  const separate: Step[] = [
    // Shown only when the repository has an optional SonarQube project; otherwise there is nothing to report.
    ...(report?.sonar ? [{ label: 'Candidate SonarQube', value: report.sonar.candidate === 'not_analyzed' ? 'Not re-scanned' : 'Not applicable', tone: 'muted' as const,
      hint: 'Tywin does not re-scan the repaired candidate with SonarQube. The baseline analysis of the PR head is shown below.' }] : []),
    { label: 'Publication', value: 'Approve & Commit', tone: 'muted', hint: 'Approve & Commit prepares a reviewed handoff here; the GitHub write runs only after you confirm it in your own terminal.' },
    { label: 'Merge', value: 'Manual on GitHub', tone: 'muted', hint: 'Tywin does not merge. Review and merge the pull request yourself on GitHub after its checks pass.' },
  ];
  const color = { ok: 'text-ok', bad: 'text-bad', muted: 'text-ink-3', gold: 'text-gold' } as const;
  const cell = (step: Step) => (
    <Tip key={step.label} content={step.hint}>
      <div className="min-w-[128px] px-4 py-3 text-left">
        <div className="text-2xs uppercase tracking-[0.08em] text-ink-4">{step.label}</div>
        <div className={cx('mt-1 text-[13px] font-medium', color[step.tone])}>{step.value}</div>
      </div>
    </Tip>
  );
  return (
    <div className="mb-5 flex flex-wrap items-stretch overflow-hidden rounded-xl border border-line bg-surface" aria-label="Verification boundary">
      <div className="flex flex-wrap items-center">{local.map(cell)}</div>
      <div className="flex items-center gap-2 border-l border-dashed border-line px-3 text-2xs text-ink-4"><span className="[writing-mode:vertical-rl] rotate-180 tracking-[0.12em] uppercase">Separate</span></div>
      <div className="flex flex-wrap items-center">{separate.map(cell)}</div>
    </div>
  );
}
