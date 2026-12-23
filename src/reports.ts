/**
 * Morning Report files: renders the executive and engineering PDFs for a finished shift and records the
 * outcome in reports.json. Generation reads persisted evidence only, makes no model request and never touches
 * brief.json, brief.md, notifications.json or run artifacts. A failure is recorded, never thrown to the shift.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildReportModel } from './report-model.ts';
import type { ReportModel } from './report-model.ts';
import { renderEngineeringPdf, renderExecutivePdf } from './report-pdf.ts';
import type { RenderOptions } from './report-pdf.ts';

export const REPORT_FILES = { executive: 'morning-brief.pdf', engineering: 'engineering-report.pdf' } as const;
export const REPORT_STATUS_FILE = 'reports.json';
export type ReportKind = keyof typeof REPORT_FILES;
export const reportKind = (value: string): ReportKind => {
  if (!Object.hasOwn(REPORT_FILES, value)) throw new Error('invalid_report_kind');
  return value as ReportKind;
};

export interface ReportFile { name: string; bytes: number; sha256: string; pages: number }
export interface ReportStatus {
  schemaVersion: 1;
  shiftId: string;
  state: 'ready' | 'failed';
  generatedAt: string;
  /** brief.json the reports were built from; a different current brief makes them stale. */
  briefSha256: string | null;
  files: Partial<Record<ReportKind, ReportFile>>;
  error?: string;
}

/** Codes only: messages from libraries could carry paths. */
const KNOWN = new Set(['report_evidence_missing', 'executive_brief_overflow']);
const code = (error: unknown) => (error instanceof Error && KNOWN.has(error.message) ? error.message : 'report_render_failed');
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

function atomicWrite(path: string, bytes: Buffer | string) {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, bytes, { mode: 0o600 });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

export interface ReportRenderer {
  model(root: string, shiftId: string): ReportModel;
  executive(model: ReportModel): Promise<Buffer>;
  engineering(model: ReportModel, options?: RenderOptions): Promise<Buffer>;
}
export const defaultRenderer: ReportRenderer = { model: buildReportModel, executive: renderExecutivePdf, engineering: renderEngineeringPdf };

export interface WriteReportsOptions extends RenderOptions {
  /** Write here instead of the shift directory (used to package historical evidence without touching it). */
  outDir?: string;
  now?: () => Date;
  renderer?: ReportRenderer;
}

const inFlight = new Map<string, Promise<ReportStatus>>();

/**
 * Renders both PDFs into memory first and only then replaces the files, so a failure leaves any previous
 * good reports in place. Concurrent calls for the same shift share one generation.
 */
export function writeReports(root: string, shiftId: string, options: WriteReportsOptions = {}): Promise<ReportStatus> {
  const outDir = options.outDir ?? join(root, '.tywin', 'shifts', shiftId);
  const key = `${outDir}\u0000${shiftId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const task = generate(root, shiftId, outDir, options).finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}

async function generate(root: string, shiftId: string, outDir: string, options: WriteReportsOptions): Promise<ReportStatus> {
  const renderer = options.renderer ?? defaultRenderer;
  const now = (options.now ?? (() => new Date()))().toISOString();
  let briefSha256: string | null = null;
  try {
    const model = renderer.model(root, shiftId);
    briefSha256 = model.source.briefSha256;
    const executive = await renderer.executive(model);
    const engineering = await renderer.engineering(model, options);
    if (pages(executive) !== 1) throw new Error('executive_brief_overflow');
    mkdirSync(outDir, { recursive: true });
    const files: ReportStatus['files'] = {};
    for (const [kind, bytes] of [['executive', executive], ['engineering', engineering]] as const) {
      atomicWrite(join(outDir, REPORT_FILES[kind]), bytes);
      files[kind] = { name: REPORT_FILES[kind], bytes: bytes.length, sha256: sha256(bytes), pages: pages(bytes) };
    }
    const status: ReportStatus = { schemaVersion: 1, shiftId, state: 'ready', generatedAt: now, briefSha256, files };
    atomicWrite(join(outDir, REPORT_STATUS_FILE), `${JSON.stringify(status, null, 2)}\n`);
    return status;
  } catch (error) {
    const previous = readReportStatus(outDir);
    const status: ReportStatus = { schemaVersion: 1, shiftId, state: 'failed', generatedAt: now, briefSha256,
      files: previous?.state === 'ready' ? previous.files : {}, error: code(error) };
    try {
      if (existsSync(outDir)) atomicWrite(join(outDir, REPORT_STATUS_FILE), `${JSON.stringify(status, null, 2)}\n`);
    } catch { /* Recording the failure is best effort; the caller still gets the status. */ }
    return status;
  }
}

export function readReportStatus(directory: string): ReportStatus | null {
  try {
    const value = JSON.parse(readFileSync(join(directory, REPORT_STATUS_FILE), 'utf8')) as ReportStatus;
    return value?.schemaVersion === 1 && (value.state === 'ready' || value.state === 'failed') ? value : null;
  } catch { return null; }
}
