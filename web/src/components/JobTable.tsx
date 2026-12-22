import { ChevronRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import type { Job, ShiftView } from '../api/types.ts';
import { humanize, relative, shortSha } from '../lib/format.ts';
import { scopeNote } from '../lib/workflow.ts';
import { Badge, JobStatusBadge, Mono, Tip, cx } from './ui.tsx';

/**
 * Compact revision table. Row click opens `onSelect` (a detail drawer) when given, otherwise the
 * repair review. The title link always goes to the repair review.
 */
export function JobTable({ jobs, showRepository = true, dense, onSelect, shifts, selectedId }: {
  jobs: Job[]; showRepository?: boolean; dense?: boolean; onSelect?: (job: Job) => void; shifts?: readonly ShiftView[]; selectedId?: number;
}) {
  const navigate = useNavigate();
  const cell = dense ? 'py-2' : 'py-2.5';
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr className="border-b border-line text-2xs font-medium uppercase tracking-[0.08em] text-ink-4">
            <th scope="col" className="py-2.5 pr-3 pl-5 font-medium">Pull request</th>
            {showRepository && <th scope="col" className="hidden px-3 py-2.5 font-medium sm:table-cell">Repository</th>}
            <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
            <th scope="col" className="hidden px-3 py-2.5 font-medium lg:table-cell">Head</th>
            <th scope="col" className="hidden px-3 py-2.5 text-right font-medium sm:table-cell">Updated</th>
            <th scope="col" className="w-8 pr-4"><span className="sr-only">Details</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {jobs.map((job) => {
            const note = scopeNote(job, shifts);
            return (
              <tr key={job.id} onClick={() => (onSelect ? onSelect(job) : navigate(`/repairs/${job.id}`))}
                className={cx('group cursor-pointer transition-colors hover:bg-hover', !job.current && 'opacity-60', selectedId === job.id && 'bg-hover')} data-testid="job-row">
                <td className={cx(cell, 'max-w-[220px] pr-3 pl-5 sm:max-w-[440px]')}>
                  <div className="flex items-center gap-2.5">
                    <Mono className="w-7 shrink-0 text-ink-4">#{job.number}</Mono>
                    <Link to={`/repairs/${job.id}`} onClick={(event) => event.stopPropagation()}
                      className="truncate text-ink transition-colors hover:text-gold">{job.title}</Link>
                    {!job.current && <Badge tone="muted" title="An older revision of this pull request, kept for history">Historical</Badge>}
                  </div>
                </td>
                {showRepository && <td className={cx(cell, 'hidden px-3 sm:table-cell')}><Mono className="text-xs text-ink-3">{job.repository.split('/').at(-1)}</Mono></td>}
                <td className={cx(cell, 'px-3')}>
                  <div className="flex items-center gap-2">
                    <JobStatusBadge status={job.status} />
                    {note ? <Tip content={note.hint}><span className="text-2xs text-ink-4">{note.label}</span></Tip>
                      : job.outcome && job.status !== 'repaired' && job.status !== 'healthy'
                        ? <span className="truncate text-2xs text-ink-4">{humanize(job.outcome)}</span> : null}
                  </div>
                </td>
                <td className={cx(cell, 'hidden px-3 lg:table-cell')}><Mono className="text-xs text-ink-4" title={job.headSha}>{shortSha(job.headSha)}</Mono></td>
                <td className={cx(cell, 'tabular hidden px-3 text-right text-xs text-ink-4 sm:table-cell')} title={job.updatedAt}>{relative(job.updatedAt)}</td>
                <td className={cx(cell, 'pr-4 text-ink-4')}><ChevronRight className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
