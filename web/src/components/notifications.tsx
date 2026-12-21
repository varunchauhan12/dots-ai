/**
 * Notification status as recorded by the backend. Destinations are configured only in the backend
 * environment; the console shows whether one is configured and what was actually delivered.
 */
import { BellOff, Send } from 'lucide-react';
import type { DeliveryAttempt, DeliveryRecord, NotificationChannelStatus, ShiftNotificationView } from '../api/types.ts';
import { dateTime, humanize } from '../lib/format.ts';
import { Badge, EmptyState, KeyValue, Mono } from './ui.tsx';

type Tone = Parameters<typeof Badge>[0]['tone'];

const STATUS: Record<DeliveryRecord['status'], { label: string; tone: Tone; detail: string }> = {
  delivered: { label: 'Delivered', tone: 'ok', detail: 'The destination confirmed the message.' },
  ambiguous: { label: 'Ambiguous', tone: 'gold', detail: 'The request may or may not have posted the brief. Tywin does not resend it automatically, so check the destination.' },
  rejected: { label: 'Rejected', tone: 'bad', detail: 'The destination refused the request. It is not retried; check the webhook configuration.' },
  failed: { label: 'Not delivered', tone: 'bad', detail: 'Every attempt was refused before delivery (rate limit or no connection).' },
  sending: { label: 'Sending', tone: 'info', detail: 'A request is in flight.' },
  pending: { label: 'Pending', tone: 'muted', detail: 'Delivery has not been attempted yet.' },
};

const ATTEMPT: Record<DeliveryAttempt['outcome'], string> = {
  in_flight: 'In flight',
  delivered: 'Delivered',
  rate_limited: 'Rate limited (not delivered)',
  not_sent: 'No connection (not delivered)',
  rejected: 'Rejected',
  server_error_ambiguous: 'Server error (ambiguous)',
  timeout_ambiguous: 'Timed out (ambiguous)',
  connection_ambiguous: 'Connection lost (ambiguous)',
  interrupted_ambiguous: 'Process stopped mid-request (ambiguous)',
};

const CHANNEL_LABEL: Record<string, string> = { discord: 'Discord' };

export function DeliveryBadge({ status }: { status: DeliveryRecord['status'] }) {
  return <Badge tone={STATUS[status].tone} dot>{STATUS[status].label}</Badge>;
}

function Delivery({ delivery, maxAttempts }: { delivery: DeliveryRecord; maxAttempts?: number }) {
  const status = STATUS[delivery.status];
  return (
    <div className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink">{CHANNEL_LABEL[delivery.channel] ?? delivery.channel}</span>
        <DeliveryBadge status={delivery.status} />
        <span className="ml-auto text-2xs text-ink-4">{delivery.destination}</span>
      </div>
      <p className="text-xs leading-relaxed text-ink-3">{status.detail}{delivery.reason && delivery.status === 'failed' ? ` Reason: ${humanize(delivery.reason)}.` : ''}</p>
      <KeyValue items={[
        ['Delivered at', delivery.deliveredAt ? dateTime(delivery.deliveredAt) : '—'],
        ['Message ID', delivery.messageId ? <Mono>{delivery.messageId}</Mono> : '—'],
        ['Attempts', <span className="tabular">{delivery.attempts.length}{maxAttempts ? ` of ${maxAttempts}` : ''}</span>],
        ['Brief digest', delivery.briefDigest ? <Mono title={delivery.briefDigest}>{delivery.briefDigest.slice(0, 12)}</Mono> : '—'],
      ]} />
      {delivery.attempts.length > 0 && (
        <ol className="space-y-1 border-l border-line pl-3">
          {delivery.attempts.map((attempt, index) => (
            <li key={`${attempt.at}-${index}`} className="flex flex-wrap gap-x-3 text-2xs">
              <span className="tabular text-ink-4">{dateTime(attempt.at)}</span>
              <span className="text-ink-2">{ATTEMPT[attempt.outcome]}</span>
              {attempt.httpStatus !== null && <Mono className="text-ink-4">HTTP {attempt.httpStatus}</Mono>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Morning Brief: what was actually delivered for this shift. */
export function DeliveryStatus({ view, maxAttempts }: { view: ShiftNotificationView; maxAttempts?: number }) {
  if (!view.eligible) {
    return <EmptyState icon={<BellOff className="size-5" />} title="Not eligible for notification">
      This shift started before brief notifications existed. Tywin does not notify for historical shifts.
    </EmptyState>;
  }
  if (view.deliveries.length === 0) {
    return <EmptyState icon={<Send className="size-5" />} title={view.skipped ? 'No destination configured' : 'Not delivered yet'}>
      {view.skipped
        ? `The brief was published ${dateTime(view.skipped.at)} with no valid notification destination configured on the backend.`
        : 'Delivery starts after the shift ends and its brief is saved.'}
    </EmptyState>;
  }
  return <div className="divide-y divide-line">{view.deliveries.map((delivery) => <Delivery key={delivery.channel} delivery={delivery} maxAttempts={maxAttempts} />)}</div>;
}

/** Settings: whether a destination is configured. Never shows or edits the destination itself. */
export function ChannelStatus({ status }: { status: NotificationChannelStatus }) {
  const state = !status.configured ? { label: 'Not configured', tone: 'muted' as Tone }
    : !status.valid ? { label: 'Invalid destination', tone: 'bad' as Tone }
    : { label: 'Configured', tone: 'ok' as Tone };
  return (
    <div className="space-y-3 px-5 py-4">
      <div className="flex items-center gap-2">
        <span className="text-[13px] text-ink">{CHANNEL_LABEL[status.channel] ?? status.channel}</span>
        <Badge tone={state.tone} dot>{state.label}</Badge>
      </div>
      <KeyValue items={[
        ['Destination', status.destination ?? '—'],
        ['Repository names', status.valid ? (status.includesRepositories ? 'Sent (explicitly authorized)' : 'Withheld; repositories are numbered') : '—'],
        ['Attempt limit', <span className="tabular">{status.maxAttempts} per shift, across restarts</span>],
      ]} />
      {!status.valid && status.configured && (
        <p className="text-xs leading-relaxed text-bad">The backend rejected the configured webhook URL, so no brief will be sent. It must be an https://discord.com/api/webhooks/… URL without a query string.</p>
      )}
    </div>
  );
}
