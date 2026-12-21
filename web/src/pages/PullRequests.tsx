import { GitPullRequest } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { api } from '../api/client.ts';
import { JOB_STATUSES, type JobStatus } from '../api/types.ts';
import { JobTable } from '../components/JobTable.tsx';
import { EmptyState, ErrorState, JOB_STATUS_LABEL, LoadingBlock, PageHeader, Panel, Select, cx } from '../components/ui.tsx';
import { useRepositories } from '../hooks/data.tsx';
import { useResource } from '../hooks/useResource.ts';

export function PullRequests() {
  const [params, setParams] = useSearchParams();
  const repository = params.get('repository') ?? '';
  const status = (params.get('status') ?? '') as JobStatus | '';
  const scope = params.get('scope') === 'all' ? 'all' : 'current';
  const repositories = useRepositories();
  const jobs = useResource(`jobs:${repository}:${status}`, () => api.jobs({ repository: repository || undefined, status: status || undefined }), { intervalMs: 10_000 });
  const rows = (jobs.data ?? []).filter((job) => scope === 'all' || job.current).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <div>
      <PageHeader title="Pull Requests" description="Discovered pull request revisions and their queue status. Reading this list never triggers a GitHub fetch; it reflects the last queue reconciliation." />
      <Panel>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
          <Select aria-label="Repository" value={repository} onChange={(event) => set('repository', event.target.value)} className="w-56">
            <option value="">All repositories</option>
            {repositories.data?.map((repo) => <option key={repo.id} value={repo.name}>{repo.name}</option>)}
          </Select>
          <Select aria-label="Status" value={status} onChange={(event) => set('status', event.target.value)} className="w-48">
            <option value="">Any status</option>
            {JOB_STATUSES.map((value) => <option key={value} value={value}>{JOB_STATUS_LABEL[value]}</option>)}
          </Select>
          <div className="flex rounded-md border border-line p-0.5" role="group" aria-label="Revision scope">
            {(['current', 'all'] as const).map((value) => (
              <button key={value} type="button" onClick={() => set('scope', value === 'all' ? 'all' : '')} aria-pressed={scope === value}
                className={cx('h-6 rounded px-2.5 text-xs transition-colors', scope === value ? 'bg-raised text-ink' : 'text-ink-3 hover:text-ink-2')}>
                {value === 'current' ? 'Current revisions' : 'Include historical'}
              </button>
            ))}
          </div>
          <span className="ml-auto text-xs text-ink-3">{jobs.data ? `${rows.length} shown` : ''}</span>
        </div>
        {jobs.error && !jobs.data ? <ErrorState error={jobs.error} onRetry={jobs.reload} />
          : jobs.loading ? <LoadingBlock rows={5} label="Loading pull requests" />
          : rows.length === 0 ? (
            <EmptyState icon={<GitPullRequest className="size-5" />} title={repository || status ? 'No pull requests match these filters' : 'No pull requests discovered yet'}>
              {repository || status ? 'Try another repository or status.' : 'A shift discovers open pull requests on enabled repositories.'}
            </EmptyState>
          ) : <JobTable jobs={rows} showRepository={!repository} />}
      </Panel>
    </div>
  );
}
