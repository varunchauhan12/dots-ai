import { ApiError, api } from '../api/client.ts';
import type { PublicationOperation } from '../api/types.ts';
import { useResource } from '../hooks/useResource.ts';
import { shortSha } from '../lib/format.ts';
import { Button, ErrorState, KeyValue, LoadingBlock, Mono, Panel, PanelHeader } from './ui.tsx';

function operationText(operation: PublicationOperation) {
  if (operation.state === 'submitted') return 'Submitted; if interrupted, reconcile the result on GitHub before taking action.';
  if (operation.problem) return operation.problem.message;
  return operation.commitSha ? <>Succeeded · <Mono title={operation.commitSha}>{shortSha(operation.commitSha)}</Mono></> : 'Succeeded';
}

/** Publication is observable here, but operator write credentials never reach the browser. */
export function PublicationStatus({ jobId }: { jobId: number }) {
  const { data, error, reload } = useResource(`publication:${jobId}`, () => api.publication(jobId));
  if (error instanceof ApiError && error.code === 'publication_disabled') return null;
  return (
    <Panel>
      <PanelHeader title="GitHub publication" subtitle="Read-only here. Publishing and merging require separate operator approvals."
        actions={<Button onClick={reload} size="sm" variant="ghost">Refresh publication status</Button>} />
      {error ? <ErrorState error={error} compact /> : !data ? <LoadingBlock rows={3} label="Loading publication status" /> : (
        <div className="space-y-3 p-5">
          <KeyValue items={[
            ['Publish', data.publication ? operationText(data.publication) : data.publish.eligible ? 'Eligible for publish approval' : data.publish.message],
            ['Merge', data.merger ? operationText(data.merger) : data.merge.eligible ? 'Eligible for merge approval' : data.merge.message],
            ...data.checks.map(({ kind, name, status }): [string, string] => [`${kind === 'ci' ? 'CI' : 'SonarQube'} · ${name}`, status]),
          ]} />
        </div>
      )}
    </Panel>
  );
}
