import { useNavigate } from 'react-router';
import type { Job } from '../api/types.ts';
import { humanize, relative, shortSha } from '../lib/format.ts';
import { Badge, JobStatusBadge, Mono, cx } from './ui.tsx';

export function JobTable({ jobs, showRepository = true, dense }: { jobs: Job[]; showRepository?: boolean; dense?: boolean }) {
  const navigate = useNavigate();
  const cell = dense ? 'py-2.5' : 'py-3';
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr className="border-b border-line text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">
            <th scope="col" className="py-2.5 pr-3 pl-5 font-medium">Pull request</th>
            {showRepository && <th scope="col" className="px-3 py-2.5 font-medium">Repository</th>}
            <th scope="col" className="px-3 py-2.5 font-medium">Head</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Outcome</th>
            <th scope="col" className="py-2.5 pr-5 pl-3 text-right font-medium">Updated</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {jobs.map((job) => (
            <tr key={job.id} onClick={() => navigate(`/repairs/${job.id}`)}
              className={cx('cursor-pointer transition-colors hover:bg-raised', !job.current && 'opacity-60')} data-testid="job-row">
              <td className={cx(cell, 'max-w-[380px] pr-3 pl-5')}>
                <div className="flex items-center gap-2">
                  <Mono className="text-ink-3">#{job.number}</Mono>
                  <a href={`/repairs/${job.id}`} onClick={(event) => { event.preventDefault(); navigate(`/repairs/${job.id}`); }}
                    className="truncate text-ink hover:text-gold">{job.title}</a>
                  {!job.current && <Badge tone="muted" title="An older revision of this pull request, kept for history">Historical</Badge>}
                </div>
              </td>
              {showRepository && <td className={cx(cell, 'px-3')}><Mono className="text-ink-2">{job.repository}</Mono></td>}
              <td className={cx(cell, 'px-3')}><Mono className="text-ink-3" title={job.headSha}>{shortSha(job.headSha)}</Mono></td>
              <td className={cx(cell, 'px-3')}><JobStatusBadge status={job.status} /></td>
              <td className={cx(cell, 'px-3 text-xs text-ink-3')}>{humanize(job.outcome)}</td>
              <td className={cx(cell, 'tabular pr-5 pl-3 text-right text-xs text-ink-3')} title={job.updatedAt}>{relative(job.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
