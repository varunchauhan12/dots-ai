import type { StreamState } from '../api/sse.ts';
import { Badge, LiveDot } from './ui.tsx';

const LABELS: Record<StreamState, string> = {
  idle: 'Closed',
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  unavailable: 'No log yet',
  unauthorized: 'Unauthorized',
  failed: 'Failed',
};

export function StreamStatus({ state, cursor, reconnects, replays }: { state: StreamState; cursor?: string | null; reconnects?: number; replays?: number }) {
  const tone = state === 'live' ? 'ok' : state === 'reconnecting' || state === 'connecting' ? 'gold' : state === 'unauthorized' || state === 'failed' ? 'bad' : 'muted';
  return (
    <div className="flex items-center gap-2 text-2xs text-ink-3">
      <Badge tone={tone === 'muted' ? 'muted' : tone} title={state === 'unavailable' ? 'The API returns 404 until the run or shift has written its event log.' : undefined}>
        <LiveDot tone={tone} pulse={state === 'live' || state === 'reconnecting' || state === 'connecting'} />
        {LABELS[state]}
      </Badge>
      {cursor != null && <span className="font-mono" title="Last fully handled SSE id (byte offset in this log). Sent as Last-Event-ID on reconnect.">cursor {cursor}</span>}
      {!!reconnects && <span title="Connections re-established with Last-Event-ID">{reconnects} reconnect{reconnects === 1 ? '' : 's'}</span>}
      {!!replays && <span title="The server rejected the cursor (409); the log was replayed from the start">{replays} replay{replays === 1 ? '' : 's'}</span>}
    </div>
  );
}
