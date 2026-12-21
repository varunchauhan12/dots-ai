import { ArrowLeft, FileDiff, History, Radio } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client.ts';
import type { JobDetail } from '../api/types.ts';
import { JobTable } from '../components/JobTable.tsx';
import { DiffViewer, Findings, TestComparison } from '../components/review.tsx';
import { PublicationPanel } from '../components/publication.tsx';
import { SonarEvidencePanel } from '../components/sonar.tsx';
import { Badge, EmptyState, ErrorState, JobStatusBadge, KeyValue, LoadingBlock, Mono, PageHeader, Panel, PanelHeader } from '../components/ui.tsx';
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
          <Link to={`/time-machine?job=${job.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-[13px] text-ink hover:border-line-strong"><History className="size-3.5" /> Time Machine</Link>
          {job.runId && <Link to={`/activity?job=${job.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-[13px] text-ink hover:border-line-strong"><Radio className="size-3.5" /> Run events</Link>}
        </>}
      />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-6">
          <Panel>
            <PanelHeader title="Test results" subtitle="Policy test scripts, run on the original revision and again after the patch" />
            <TestComparison baseline={baseline} validation={validation} />
          </Panel>
          <Panel>
            <PanelHeader title="SonarQube evidence" subtitle="Baseline analysis of the pull request head, kept separate from verification of the repaired candidate" />
            {report ? <SonarEvidencePanel verification={report.sonar} />
              : <p className="px-5 py-4 text-xs leading-relaxed text-ink-3">No report is available for this run, so no SonarQube evidence can be shown.</p>}
          </Panel>
          <Panel>
            <PanelHeader title="Agent findings" subtitle="Structured handoffs from each Tirion specialist. Model output is shown as text." />
            <Findings findings={findings} />
          </Panel>
          <Panel>
            <PanelHeader title="Verified diff" subtitle="The exact patch that passed validation. The repair workflow does not apply or publish it." />
            {!diffAvailable ? <EmptyState icon={<FileDiff className="size-5" />} title="No verified diff">{diffExplanation(detail.data)}</EmptyState>
              : diff.error ? <ErrorState error={diff.error} onRetry={diff.reload} compact />
              : diff.data === undefined ? <LoadingBlock rows={6} label="Loading diff" />
              : <DiffViewer patch={diff.data} downloadHref={`/api/jobs/${job.id}/diff`} />}
          </Panel>
          <Panel>
            <PanelHeader title="Publication and merge" subtitle="Human-approved GitHub writes, bound to the exact revision and patch. Read-only in this console." />
            <PublicationPanel job={job} patch={diffAvailable ? diff.data : undefined} />
          </Panel>
        </div>

        <Panel className="xl:sticky xl:top-20">
          <PanelHeader title="Run" />
          <div className="space-y-5 p-5">
            <KeyValue items={[
              ['Job', <Mono>{job.id}</Mono>],
              ['Run', <Mono title={job.runId ?? undefined}>{shortId(job.runId)}</Mono>],
              ['Base', <Mono title={job.baseSha}>{shortSha(job.baseSha)}</Mono>],
              ['Head', <Mono title={job.headSha}>{shortSha(job.headSha)}</Mono>],
              ['Updated', dateTime(job.updatedAt)],
              ['Report', report ? `${report.status} · ${humanize(report.outcome)}` : 'Not available'],
            ]} />
            {report && (
              <KeyValue items={[
                ['Revision', <Mono>{report.revision}</Mono>],
                ['Tests', <Mono>{report.tests.join(', ')}</Mono>],
                ['Handoffs', report.handoffs.map((handoff) => handoff.role).join(', ') || 'None'],
                ...(report.originalWorkflowRunId ? [['Workflow run', <Mono title={report.originalWorkflowRunId}>{shortId(report.originalWorkflowRunId)}</Mono>] as [string, React.ReactNode]] : []),
                ...('modelLimits' in report && report.modelLimits ? [['Model limits', `${report.modelLimits.attemptsPerRole}×${report.modelLimits.requestsPerAttempt} req, ${report.modelLimits.timeoutSeconds}s`] as [string, string]] : []),
              ]} />
            )}
            {!report && job.runId && <p className="text-xs leading-relaxed text-ink-3">The structured report is not available. It is written when the run finishes and must match this job's revision.</p>}
          </div>
        </Panel>
      </div>
    </div>
  );
}
