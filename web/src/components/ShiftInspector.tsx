import { Link } from 'react-router';
import type { ExecutionEvent, ShiftView } from '../api/types.ts';
import { dateTime, duration, humanize, relative } from '../lib/format.ts';
import { summarizeShift } from '../lib/shift.ts';
import { Dialog } from './Dialog.tsx';
import { RecoveryList } from './RecoveryList.tsx';
import { Badge, JobStatusBadge, KeyValue, Label, Mono } from './ui.tsx';

export function ShiftInspector({ view, recovery, onClose }: { view: ShiftView; recovery: ExecutionEvent[] | undefined; onClose: () => void }) {
  const state = view.persisted;
  const summary = summarizeShift(view, recovery);
  return (
    <Dialog variant="drawer" title="Inspect shift" subtitle={<Mono className="text-ink-3">{state.id}</Mono>} onClose={onClose}>
      <div className="space-y-7">
        <section>
          <Label>Status</Label>
          <div className="mt-2 flex items-center gap-2">
            <Badge tone={summary.condition === 'running' ? 'gold' : summary.condition === 'ended' ? 'muted' : 'neutral'} dot>{summary.label}</Badge>
            <Badge tone="muted">{view.process === 'running_here' ? 'process: running_here' : 'process: not_observed_here'}</Badge>
            {view.stopRequested && <Badge tone="bad">Stop requested</Badge>}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-ink-3">{summary.detail}</p>
        </section>

        <section>
          <Label>Persisted state</Label>
          <div className="mt-3">
            <KeyValue items={[
              ['Saved phase', <span>{state.phase} <span className="text-ink-4">(saved value, not a live process check)</span></span>],
              ['Started', dateTime(state.startedAt)],
              ['Deadline', `${dateTime(state.deadline)} (${relative(state.deadline)})`],
              ['Next discovery', dateTime(state.nextDiscovery)],
              ['Last seen', `${dateTime(state.lastSeen)} (${relative(state.lastSeen)})`],
              ['Ended', state.endedAt !== undefined ? `${dateTime(state.endedAt)} · ${humanize(state.reason)}` : 'Not ended'],
              ['Execution / idle / downtime', `${duration(state.executionMs)} / ${duration(state.idleMs)} / ${duration(state.downtimeMs)}`],
            ]} />
          </div>
        </section>

        <section>
          <Label>Budget</Label>
          <div className="mt-3">
            <KeyValue items={[
              ['Model requests charged', `${view.budget.charged} of ${view.budget.modelRequestLimit} (${view.budget.remaining} remaining)`],
              ['Model requests observed', view.budget.observed],
              ['Attempts without a count', state.unobservedAttempts],
              ['Jobs selected', `${view.budget.selected} of ${view.budget.jobLimit}`],
            ]} />
          </div>
        </section>

        <section>
          <Label>Configuration</Label>
          <div className="mt-3">
            <KeyValue items={[
              ['Repositories', <span className="font-mono text-[12px]">{state.config.repositories.join(', ')}</span>],
              ['Duration', duration(state.config.durationSeconds * 1000)],
              ['Discovery interval', duration(state.config.discoverySeconds * 1000)],
              ['Job timeout', duration(state.config.jobTimeoutSeconds * 1000)],
              ['Max jobs / retries', `${state.config.maxJobs} / ${state.config.maxRetries}`],
              ['Model request ceiling', state.config.maxModelRequests],
              ['PR authorization', state.config.authorizedPullRequests === undefined ? 'Any current same-repository revision (not pinned)'
                : state.config.authorizedPullRequests.length === 0 ? 'Monitoring only (no revision authorized)'
                : `${state.config.authorizedPullRequests.length} exact revision(s)`],
            ]} />
          </div>
          {!!state.config.authorizedPullRequests?.length && (
            <ul className="mt-3 divide-y divide-line rounded-md border border-line" aria-label="Authorized revisions">
              {state.config.authorizedPullRequests.map((entry) => (
                <li key={`${entry.repository}#${entry.number}`} className="px-3 py-2 font-mono text-2xs text-ink-2">
                  <span className="text-ink">{entry.repository}#{entry.number}</span>
                  <span className="block text-ink-3">base <span title={entry.baseSha}>{entry.baseSha}</span></span>
                  <span className="block text-ink-3">head <span title={entry.headSha}>{entry.headSha}</span></span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <Label>Selected jobs ({state.jobs.length})</Label>
          {state.jobs.length === 0 ? <p className="mt-2 text-xs text-ink-3">No jobs selected yet. {state.discovered.length} revision(s) discovered.</p> : (
            <ul className="mt-2 divide-y divide-line rounded-md border border-line">
              {state.jobs.map((entry) => (
                <li key={entry.job.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                  <Link to={`/repairs/${entry.job.id}`} className="font-mono text-ink hover:text-gold">{entry.job.repository}#{entry.job.number}</Link>
                  <JobStatusBadge status={entry.job.status} />
                  <span className="text-ink-3">attempts {entry.attempts}</span>
                  <span className="ml-auto text-ink-3">{entry.settled ? humanize(entry.outcome) : 'unsettled'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <Label>Recorded interruptions and recoveries</Label>
          <div className="mt-2 rounded-md border border-line">
            <RecoveryList events={recovery} compact scope="shift" />
          </div>
        </section>
      </div>
    </Dialog>
  );
}
