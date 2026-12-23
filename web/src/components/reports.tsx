import { Braces, FileDown, FileText, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ApiError, api, briefPath, reportPath } from '../api/client.ts';
import type { ReportView } from '../api/types.ts';
import { useResource } from '../hooks/useResource.ts';
import { humanize, relative } from '../lib/format.ts';
import { Badge, Button, Panel, PanelHeader, cx } from './ui.tsx';

const ERRORS: Record<string, string> = {
  report_evidence_missing: 'The saved brief or shift state could not be read.',
  executive_brief_overflow: 'The executive brief did not fit on one page.',
  report_render_failed: 'The PDF renderer failed.',
  shift_not_ended: 'The shift has not ended yet.',
};
const explain = (code: string) => ERRORS[code] ?? humanize(code);
const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

function Download({ href, icon, label, detail, disabled }: { href: string; icon: ReactNode; label: string; detail: string; disabled?: boolean }) {
  const body = (
    <>
      <span className="text-ink-3">{icon}</span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium text-ink">{label}</span>
        <span className="block truncate text-2xs text-ink-4">{detail}</span>
      </span>
    </>
  );
  const shape = 'flex min-w-0 items-center gap-3 rounded-lg border border-line bg-raised px-3 py-2.5';
  return disabled
    ? <span aria-disabled="true" className={cx(shape, 'cursor-not-allowed opacity-50')}>{body}</span>
    : <a href={href} download className={cx(shape, 'transition-colors hover:border-line-strong')}>{body}</a>;
}

function statusLine(view: ReportView): { tone: 'ok' | 'gold' | 'bad' | 'muted'; label: string; text: string } {
  if (!view.ended) return { tone: 'muted', label: 'Waiting', text: 'PDF reports are generated automatically when the shift ends.' };
  if (!view.briefAvailable) return { tone: 'muted', label: 'No brief', text: 'No brief was saved for this shift, so there is nothing to render.' };
  if (view.state === 'ready') return { tone: 'ok', label: 'Ready', text: `Generated ${relative(view.generatedAt!)} from the saved brief.` };
  if (view.state === 'stale') return { tone: 'gold', label: 'Out of date', text: 'The brief changed after these PDFs were generated. Regenerate to update them.' };
  if (view.state === 'failed') {
    const kept = view.files.executive || view.files.engineering ? ' The previous PDFs are still available.' : '';
    return { tone: 'bad', label: 'Failed', text: `Last generation failed: ${explain(view.error ?? 'report_render_failed')}${kept}` };
  }
  return { tone: 'muted', label: 'Not generated', text: 'No PDF has been generated for this shift yet.' };
}

/** Morning Report downloads. PDFs come from the backend's report route; nothing is rendered in the browser. */
export function ReportDownloads({ shiftId, repository }: { shiftId: string; repository?: string }) {
  const reports = useResource(`reports:${shiftId}`, () => api.reports(shiftId));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const generate = async () => {
    setBusy(true);
    setFailure(null);
    try { await api.generateReports(shiftId); }
    catch (error) { setFailure(explain(error instanceof ApiError ? error.code : 'report_render_failed')); }
    finally { setBusy(false); reports.reload(); }
  };
  const view = reports.data;
  const status = view ? statusLine(view) : null;
  const pdf = (kind: 'executive' | 'engineering') => view?.files[kind];
  const pages = (count: number) => `${count} page${count === 1 ? '' : 's'}`;
  return (
    <div data-no-print><Panel aria-label="Report downloads">
      <PanelHeader title="Report downloads"
        info="PDFs are rendered on this machine from the saved shift evidence. Generating them makes no model request and never re-sends a notification."
        actions={view?.ended && view.briefAvailable && (
          <Button size="sm" busy={busy || view.generating} icon={<RefreshCw className="size-3.5" />} onClick={generate}>
            {view.state === 'missing' ? 'Generate PDFs' : 'Regenerate'}
          </Button>
        )} />
      <div className="space-y-3 px-4 pb-4">
        {reports.error && !view ? (
          <p className="text-xs text-bad" role="alert">PDF status unavailable: {explain(reports.error instanceof ApiError ? reports.error.code : 'network_error')}. <button type="button" className="underline" onClick={reports.reload}>Retry</button></p>
        ) : !view ? <p className="text-xs text-ink-4" role="status">Loading report status…</p> : (
          <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3" aria-live="polite">
            <Badge tone={busy ? 'info' : status!.tone}>{busy ? 'Generating' : status!.label}</Badge>
            <span>{busy ? 'Rendering both PDFs from the saved evidence…' : status!.text}</span>
          </p>
        )}
        {failure && <p className="text-xs text-bad" role="alert">Could not generate the reports: {failure}</p>}
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Download href={reportPath(shiftId, 'executive')} icon={<FileDown className="size-4" />} label="Download Executive Brief"
            detail={pdf('executive') ? `PDF · ${pages(pdf('executive')!.pages)} · ${size(pdf('executive')!.bytes)}` : 'PDF · not generated'} disabled={!pdf('executive') || busy} />
          <Download href={reportPath(shiftId, 'engineering')} icon={<FileDown className="size-4" />} label="Download Engineering Report"
            detail={pdf('engineering') ? `PDF · ${pages(pdf('engineering')!.pages)} · ${size(pdf('engineering')!.bytes)}` : 'PDF · not generated'} disabled={!pdf('engineering') || busy} />
          <Download href={briefPath(shiftId, { repository, format: 'md' })} icon={<FileText className="size-4" />} label="Download Markdown Report"
            detail={repository ? `Markdown · ${repository}` : 'Markdown · whole shift'} />
          <Download href={briefPath(shiftId, { repository, download: true })} icon={<Braces className="size-4" />} label="Download JSON Report"
            detail={repository ? `JSON · ${repository}` : 'JSON · whole shift'} />
        </div>
        {repository && <p className="text-2xs text-ink-4">The PDFs always cover the whole shift; Markdown and JSON follow the repository filter.</p>}
      </div>
    </Panel></div>
  );
}
