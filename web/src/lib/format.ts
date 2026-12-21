export function duration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export function relative(value: string | number | null | undefined, now = Date.now()): string {
  if (value == null) return '—';
  const at = typeof value === 'number' ? value : Date.parse(value);
  if (Number.isNaN(at)) return '—';
  const diff = now - at;
  const future = diff < 0;
  const seconds = Math.abs(Math.round(diff / 1000));
  let text: string;
  if (seconds < 45) text = `${seconds}s`;
  else if (seconds < 3_600) text = `${Math.round(seconds / 60)}m`;
  else if (seconds < 86_400) text = `${Math.round(seconds / 3_600)}h`;
  else text = `${Math.round(seconds / 86_400)}d`;
  return future ? `in ${text}` : `${text} ago`;
}

export function dateTime(value: string | number | null | undefined): string {
  if (value == null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 8) : '—');

export function shortId(id: string | null | undefined): string {
  if (!id) return '—';
  const match = /^(run-|shift-|workflow_run_|workflow_checkpoint_)?([0-9a-f]{8})/i.exec(id);
  return match ? `${match[1] ?? ''}${match[2]}` : id.slice(0, 16);
}

export function humanize(code: string | null | undefined): string {
  if (!code) return '—';
  return code.replace(/_/g, ' ');
}

export const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
