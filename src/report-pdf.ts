/**
 * Renders the Morning Report PDFs from a ReportModel with PDFKit and the Geist typeface (both bundled npm
 * dependencies; no browser or system tools). Output is deterministic: fixed document dates come from the
 * shift itself, and every chart is drawn from model numbers only.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import PDFDocument from 'pdfkit';
import type { ReportModel, ReportPr } from './report-model.ts';

const require = createRequire(import.meta.url);
const FONTS = join(dirname(require.resolve('geist/font')), '..', 'dist', 'fonts');
const FACES = {
  sans: join(FONTS, 'geist-sans', 'Geist-Regular.ttf'), medium: join(FONTS, 'geist-sans', 'Geist-Medium.ttf'),
  semibold: join(FONTS, 'geist-sans', 'Geist-SemiBold.ttf'), bold: join(FONTS, 'geist-sans', 'Geist-Bold.ttf'),
  mono: join(FONTS, 'geist-mono', 'GeistMono-Regular.ttf'), monoMedium: join(FONTS, 'geist-mono', 'GeistMono-Medium.ttf'),
} as const;
type Face = keyof typeof FACES;

/** Tywin palette adapted for paper: charcoal ink, muted gold accent, warm neutral surfaces, restrained status colours. */
const C = {
  charcoal: '#101215', ink: '#1B1E23', ink2: '#3E434B', muted: '#6B7079', faint: '#9CA1A9', line: '#E4DED2', surface: '#F6F3EC',
  gold: '#A8843E', goldBright: '#D5BC86', goldSoft: '#F1E8D4', ok: '#2E7A53', okSoft: '#E4F0E8', bad: '#A64A3A', badSoft: '#F6E4E0',
  info: '#4A6D93', infoSoft: '#E5ECF4', white: '#FFFFFF',
} as const;

const A4 = { width: 595.28, height: 841.89 };
const M = { x: 46, top: 64, bottom: 56 };
const W = A4.width - M.x * 2;

export interface RenderOptions {
  /** Base URL for evidence links, e.g. a public GitHub folder. Without it, evidence is cited by relative path only. */
  evidenceBaseUrl?: string;
  /**
   * Maps a model evidence path to the published file, when the public package uses a different layout.
   * `null` omits the file; `projection` marks a published file that is a redacted copy of the original.
   */
  evidenceName?: (path: string) => string | { name: string; projection: true } | null;
}

/* ---------------------------------------------------------------------------------------------- formatting */

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) { const rest = seconds % 60; return `${Math.floor(seconds / 60)}m${rest ? ` ${rest}s` : ''}`; }
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (iso: string) => { const d = new Date(iso); return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const stamp = (iso: string | null) => iso ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC` : '—';
const clock = (iso: string | null) => iso ? iso.slice(11, 19) : '—';
const short = (sha: string) => sha.slice(0, 8);
const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
const ROLE: Record<string, string> = { investigator: 'Investigator', repair_engineer: 'Repair Engineer', reviewer: 'Reviewer' };

/* ---------------------------------------------------------------------------------------------- drawing kit */

type Doc = PDFKit.PDFDocument;

function createDoc(model: ReportModel, title: string) {
  const date = new Date(model.shift.endedAt ?? model.shift.startedAt);
  const doc = new PDFDocument({ size: 'A4', bufferPages: true, autoFirstPage: false, margins: { top: M.top, bottom: M.bottom, left: M.x, right: M.x },
    info: { Title: title, Author: 'Tywin AI', Subject: `Shift ${model.shift.id}`, Creator: 'Tywin AI', Producer: 'Tywin AI', CreationDate: date, ModDate: date },
    pdfVersion: '1.7', lang: 'en-GB', displayTitle: true });
  for (const [name, path] of Object.entries(FACES)) doc.registerFont(name, path);
  return doc;
}

const font = (doc: Doc, face: Face, size: number, color: string = C.ink) => doc.font(face).fontSize(size).fillColor(color);

function logo(doc: Doc, x: number, y: number, size: number) {
  const s = size / 32;
  doc.save().roundedRect(x, y, size, size, 7 * s).fill(C.charcoal);
  doc.lineWidth(2.4 * s).lineCap('round').strokeColor(C.goldBright)
    .moveTo(x + 9 * s, y + 10.5 * s).lineTo(x + 23 * s, y + 10.5 * s).stroke()
    .moveTo(x + 16 * s, y + 10.5 * s).lineTo(x + 16 * s, y + 22.5 * s).stroke();
  doc.circle(x + 16 * s, y + 24.2 * s, 1.3 * s).fillOpacity(0.6).fill(C.goldBright).fillOpacity(1).restore();
}

/** Draws one line of text without moving the layout cursor. */
function inline(doc: Doc, text: string, x: number, y: number, options: PDFKit.Mixins.TextOptions = {}) {
  const keep = doc.y;
  doc.text(text, x, y, { lineBreak: false, ...options });
  doc.y = keep;
}

function label(doc: Doc, text: string, x: number, y: number, _width?: number, color: string = C.muted) {
  font(doc, 'medium', 6.8, color);
  inline(doc, text.toUpperCase(), x, y, { characterSpacing: 0.9 });
}

function badge(doc: Doc, text: string, x: number, y: number, tone: 'ok' | 'bad' | 'gold' | 'info' | 'muted') {
  const colors = { ok: [C.okSoft, C.ok], bad: [C.badSoft, C.bad], gold: [C.goldSoft, C.gold], info: [C.infoSoft, C.info], muted: [C.surface, C.muted] }[tone];
  font(doc, 'semibold', 7.2);
  const w = doc.widthOfString(text) + 12;
  doc.roundedRect(x, y, w, 14, 3.5).fill(colors[0]);
  font(doc, 'semibold', 7.2, colors[1]);
  inline(doc, text, x + 6, y + 3.4);
  return w;
}

/** Page chrome on every page: running header and footer with page numbers. Drawn after layout, so totals are known. */
function chrome(doc: Doc, model: ReportModel, kind: string) {
  const range = doc.bufferedPageRange();
  for (let index = range.start; index < range.start + range.count; index++) {
    doc.switchToPage(index);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    logo(doc, M.x, 26, 15);
    font(doc, 'semibold', 8.5).text('Tywin', M.x + 21, 29.5, { lineBreak: false });
    font(doc, 'sans', 7.5, C.muted).text(`${kind} · ${longDate(model.shift.endedAt ?? model.shift.startedAt)}`, M.x + 49, 30.2, { lineBreak: false });
    font(doc, 'mono', 7, C.faint).text(model.shift.id, M.x, 30.4, { width: W, align: 'right', lineBreak: false });
    doc.moveTo(M.x, 48).lineTo(M.x + W, 48).lineWidth(0.6).strokeColor(C.line).stroke();
    doc.moveTo(M.x, A4.height - 38).lineTo(M.x + W, A4.height - 38).lineWidth(0.6).strokeColor(C.line).stroke();
    font(doc, 'sans', 7, C.faint).text('Generated by Tywin from persisted shift evidence · no model requests were made to produce this report',
      M.x, A4.height - 30, { width: W - 70, lineBreak: false });
    font(doc, 'medium', 7, C.muted).text(`Page ${index - range.start + 1} of ${range.count}`, M.x, A4.height - 30, { width: W, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

/** Starts a new page if fewer than `need` points remain. */
function ensure(doc: Doc, need: number) {
  if (doc.y + need > A4.height - M.bottom) doc.addPage();
}

function heading(doc: Doc, text: string, kicker?: string) {
  ensure(doc, 110);
  if (doc.y > M.top + 4) doc.y += 14;
  if (kicker) { label(doc, kicker, M.x, doc.y, W, C.gold); doc.y += 11; }
  font(doc, 'semibold', 15).text(text, M.x, doc.y, { width: W });
  doc.y += 6;
}

function subheading(doc: Doc, text: string) {
  ensure(doc, 34);
  doc.y += 6;
  font(doc, 'semibold', 9.5).text(text, M.x, doc.y, { width: W });
  doc.y += 3;
}

function paragraph(doc: Doc, text: string, options: { size?: number; color?: string; indent?: number } = {}) {
  const indent = options.indent ?? 0;
  font(doc, 'sans', options.size ?? 8.8, options.color ?? C.ink2).text(text, M.x + indent, doc.y, { width: W - indent, lineGap: 1.6 });
  doc.y += 3;
}

function bullets(doc: Doc, items: string[], color: string = C.ink2, size = 8.6) {
  for (const item of items) {
    ensure(doc, 18);
    const y = doc.y;
    doc.circle(M.x + 3, y + 4.6, 1.4).fill(C.gold);
    font(doc, 'sans', size, color).text(item, M.x + 11, y, { width: W - 11, lineGap: 1.4 });
    doc.y += 2.5;
  }
}

/** Two-column key/value grid; values may be links. */
function facts(doc: Doc, rows: [string, string, string?][], columns = 2) {
  doc.y += 2;
  const colW = W / columns, keyW = 74;
  for (let i = 0; i < rows.length; i += columns) {
    ensure(doc, 24);
    const y = doc.y;
    let height = 0;
    rows.slice(i, i + columns).forEach(([key, value, link], column) => {
      const x = M.x + column * colW;
      font(doc, 'sans', 7.6, C.muted).text(key, x, y, { width: keyW, lineBreak: false });
      const mono = /^[0-9a-f]{8,}|^run-|^shift-|^https?:|^[\w.-]+\/[\w.-]+#\d+$/.test(value);
      font(doc, mono ? 'mono' : 'sans', mono ? 6.8 : 8, link ? C.info : C.ink).text(value, x + keyW, y, { width: colW - keyW - 8, link, underline: Boolean(link) });
      height = Math.max(height, doc.y - y);
    });
      doc.y = y + height + 3;
  }
  doc.y += 4;
}

/** A compact table with a header row, zebra-free hairlines and optional per-cell colour. */
function table(doc: Doc, columns: { title: string; width: number; align?: 'left' | 'right' | 'center'; mono?: boolean }[],
    rows: { cells: string[]; colors?: (string | undefined)[]; links?: (string | undefined)[] }[], options: { size?: number; rowGap?: number } = {}) {
  const size = options.size ?? 7.8, gap = options.rowGap ?? 4.2;
  const headerRow = () => {
    let x = M.x;
    for (const column of columns) { label(doc, column.title, x, doc.y); x += column.width; }
    doc.y += 11;
    doc.moveTo(M.x, doc.y - 2).lineTo(M.x + W, doc.y - 2).lineWidth(0.6).strokeColor(C.line).stroke();
  };
  ensure(doc, 40);
  doc.y += 2;
  headerRow();
  for (const row of rows) {
    const heights = row.cells.map((cell, index) => {
      font(doc, columns[index]!.mono ? 'mono' : 'sans', columns[index]!.mono ? size - 0.6 : size);
      return doc.heightOfString(cell, { width: columns[index]!.width - 6 });
    });
    const height = Math.max(...heights) + gap;
    if (doc.y + height > A4.height - M.bottom) { doc.addPage(); headerRow(); }
    const y = doc.y;
    let x = M.x;
    row.cells.forEach((cell, index) => {
      const column = columns[index]!;
      font(doc, column.mono ? 'mono' : 'sans', column.mono ? size - 0.6 : size, row.colors?.[index] ?? C.ink)
        .text(cell, x, y + gap / 2, { width: column.width - 6, align: column.align, link: row.links?.[index], underline: Boolean(row.links?.[index]) });
      x += column.width;
    });
    doc.y = y + height;
    doc.moveTo(M.x, doc.y).lineTo(M.x + W, doc.y).lineWidth(0.4).strokeColor(C.line).stroke();
  }
  doc.y += 6;
}

/* ---------------------------------------------------------------------------------------------- executive page */

function metricCard(doc: Doc, x: number, y: number, w: number, h: number, title: string, value: string, hint: string, tone: 'gold' | 'ok' | 'bad' | 'ink' = 'ink') {
  doc.roundedRect(x, y, w, h, 6).fill(tone === 'gold' ? C.goldSoft : C.surface);
  label(doc, title, x + 10, y + 9, w - 20, tone === 'gold' ? C.gold : C.muted);
  font(doc, 'semibold', h > 60 ? 24 : 15, { gold: C.ink, ok: C.ok, bad: C.bad, ink: C.ink }[tone]);
  inline(doc, value, x + 10, y + (h > 60 ? 21 : 19));
  font(doc, 'sans', 7, C.muted);
  inline(doc, hint, x + 10, y + h - 14, { width: w - 20, ellipsis: true });
}

/** One page, always: sections shrink to their most important rows and point to the engineering report. */
export function renderExecutivePage(doc: Doc, model: ReportModel) {
  doc.addPage();
  const { shift, totals, model: budget } = model;
  let y = M.top + 4;
  label(doc, 'Morning Brief', M.x, y, W, C.gold);
  font(doc, 'semibold', 21).text(longDate(shift.endedAt ?? shift.startedAt), M.x, y + 11, { width: W, lineBreak: false });
  y += 40;
  const ended = shift.endedAt ? `${stamp(shift.startedAt)}  →  ${stamp(shift.endedAt)}` : `Started ${stamp(shift.startedAt)} · still running`;
  font(doc, 'sans', 8.4, C.muted).text(`${ended}  ·  ${formatDuration(shift.wallMs)} unattended  ·  ${model.shift.endedAt ? reasonLine(model) : 'in progress'}`, M.x, y, { width: W, lineBreak: false });
  y += 17;
  font(doc, 'sans', 10.6, C.ink2).text(model.summary, M.x, y, { width: W, lineGap: 2 });
  y = doc.y + 12;

  // Headline metrics.
  const gap = 8, big = (W - gap * 3) / 4;
  metricCard(doc, M.x, y, big, 70, 'Verified repairs', String(totals.repaired), `of ${plural(totals.processed, 'processed PR')}`, 'gold');
  metricCard(doc, M.x + (big + gap), y, big, 70, 'Failures eliminated', String(totals.failuresEliminated), 'by verified repairs', totals.failuresEliminated ? 'ok' : 'ink');
  metricCard(doc, M.x + (big + gap) * 2, y, big, 70, 'Healthy PRs', String(totals.healthy), 'already passing, no change', 'ink');
  metricCard(doc, M.x + (big + gap) * 3, y, big, 70, 'Unresolved', String(totals.unresolved), totals.unresolved ? 'need your attention' : 'nothing to follow up', totals.unresolved ? 'bad' : 'ink');
  y += 78;
  const small = (W - gap * 3) / 4;
  metricCard(doc, M.x, y, small, 54, 'Pull requests', `${totals.processed} / ${totals.discovered}`, 'processed / discovered');
  metricCard(doc, M.x + (small + gap), y, small, 54, 'Not selected', String(totals.notSelected), 'outside shift authorization');
  metricCard(doc, M.x + (small + gap) * 2, y, small, 54, 'Model requests', budget.ceiling ? `${budget.charged} / ${budget.ceiling}` : String(budget.charged),
    budget.ceiling ? `${Math.round((budget.charged / budget.ceiling) * 100)}% of budget · ${budget.observed} observed` : `${budget.observed} observed`);
  metricCard(doc, M.x + (small + gap) * 3, y, small, 54, 'Repositories', String(totals.repositories), plural(totals.repositories, 'repository', 'repositories') + ' covered');
  y += 66;

  // Time breakdown, drawn to scale.
  label(doc, 'Where the time went', M.x, y, W);
  y += 12;
  const total = Math.max(1, shift.executionMs + shift.idleMs + shift.downtimeMs);
  const parts = [{ ms: shift.executionMs, color: C.charcoal, name: 'Execution' }, { ms: shift.idleMs, color: C.goldBright, name: 'Monitoring' },
    { ms: shift.downtimeMs, color: C.bad, name: 'Downtime' }];
  let x = M.x;
  doc.roundedRect(M.x, y, W, 9, 4.5).fill(C.surface);
  for (const part of parts) {
    if (!part.ms) continue;
    const w = Math.max(2.5, (part.ms / total) * W);
    doc.rect(x, y, Math.min(w, M.x + W - x), 9).fill(part.color);
    x += w;
  }
  y += 15;
  x = M.x;
  for (const part of parts) {
    doc.circle(x + 3, y + 3.4, 2.6).fill(part.color);
    font(doc, 'sans', 7.8, C.ink2).text(`${part.name} ${formatDuration(part.ms)}`, x + 9, y, { lineBreak: false });
    x += 118;
  }
  font(doc, 'sans', 7.8, C.muted).text(`${shift.polls.count} discovery polls${shift.polls.maxGapMs ? `, longest gap ${formatDuration(shift.polls.maxGapMs)}` : ''}`,
    M.x, y, { width: W, align: 'right', lineBreak: false });
  y += 20;

  // Outcomes per pull request, with failing tests drawn to scale.
  const rows = model.prs.slice().sort((a, b) => order(a) - order(b) || a.repository.localeCompare(b.repository) || a.number - b.number);
  const multi = model.repositories.length > 1;
  // Space for the repository list and the three closing columns, so they are never cut short.
  const repoBlock = model.repositories.length ? 23 + Math.min(4, model.repositories.length) * 12 + (model.repositories.length > 4 ? 12 : 0) : 0;
  const reserved = 140 + repoBlock;
  const rowH = 17;
  const fit = Math.max(3, Math.floor((A4.height - M.bottom - reserved - y - 30) / rowH));
  const shown = rows.slice(0, fit);
  label(doc, 'Pull requests', M.x, y, W);
  if (rows.length) label(doc, 'Failing tests  before → after', M.x + W - 178, y, 178);
  y += 12;
  const maxFailing = Math.max(1, ...rows.map((pr) => pr.failingBeforeTotal));
  for (const pr of shown) {
    doc.moveTo(M.x, y - 2).lineTo(M.x + W, y - 2).lineWidth(0.4).strokeColor(C.line).stroke();
    font(doc, 'mono', 7.6, C.muted).text(`#${pr.number}`, M.x, y + 2.5, { width: 30, lineBreak: false });
    const name = multi ? `${pr.repository.split('/')[1]} · ${pr.title}` : pr.title;
    font(doc, 'sans', 8.2).text(name, M.x + 30, y + 2, { width: W - 30 - 268, lineBreak: false, ellipsis: true, link: pr.url });
    const tone = pr.result === 'repaired' ? 'gold' : pr.result === 'healthy' ? 'ok' : 'bad';
    badge(doc, pr.result === 'repaired' ? 'Repaired' : pr.result === 'healthy' ? 'Healthy' : 'Unresolved', M.x + W - 262, y, tone);
    const barX = M.x + W - 178, barW = 112;
    if (pr.failingBeforeTotal) {
      doc.roundedRect(barX, y + 4, Math.max(3, (pr.failingBeforeTotal / maxFailing) * barW), 6, 3).fill(C.bad);
      font(doc, 'medium', 7.6, C.ink2).text(`${pr.failingBeforeTotal} → ${pr.result === 'repaired' ? pr.failingAfterTotal : '—'}`, barX + barW + 8, y + 2.5, { width: 58, lineBreak: false });
    } else {
      font(doc, 'sans', 7.6, C.ok).text(`0 failing of ${pr.tests.before.reduce((s, t) => s + t.total, 0)}`, barX, y + 2.5, { width: 178, lineBreak: false });
    }
    y += rowH;
  }
  if (rows.length > shown.length) {
    font(doc, 'sans', 7.6, C.muted).text(`+${rows.length - shown.length} more pull requests: see the engineering report.`, M.x + 30, y + 1, { width: W - 30, lineBreak: false });
    y += 13;
  }
  if (!rows.length) {
    font(doc, 'sans', 8.2, C.muted).text(model.totals.notSelected ? 'No pull request was authorized for repair in this shift.' : 'No pull request was processed.', M.x, y + 2, { width: W });
    y += 16;
  }
  doc.moveTo(M.x, y - 2).lineTo(M.x + W, y - 2).lineWidth(0.4).strokeColor(C.line).stroke();
  y += 8;

  // Repositories (only when there is more than one), then the three closing columns.
  if (model.repositories.length) {
    label(doc, 'Repositories', M.x, y, W);
    y += 11;
    for (const repo of model.repositories.slice(0, 4)) {
      const parts = [repo.repaired && `${repo.repaired} repaired`, repo.healthy && `${repo.healthy} healthy`, repo.unresolved && `${repo.unresolved} unresolved`,
        repo.notSelected && `${repo.notSelected} not selected`].filter(Boolean).join(' · ') || `${plural(repo.discovered, 'PR')} watched`;
      font(doc, 'medium', 8).text(repo.name, M.x, y, { width: 190, lineBreak: false, ellipsis: true });
      font(doc, 'sans', 8, C.ink2).text(parts, M.x + 196, y, { width: W - 196, lineBreak: false, ellipsis: true });
      y += 12;
    }
    if (model.repositories.length > 4) { font(doc, 'sans', 7.6, C.muted).text(`+${model.repositories.length - 4} more repositories`, M.x, y, { lineBreak: false }); y += 12; }
    y += 6;
  }
  const colW = (W - 24) / 3, columnsTop = y;
  const column = (index: number, title: string, items: string[]) => {
    const cx = M.x + index * (colW + 12);
    label(doc, title, cx, columnsTop, colW, index === 2 ? C.gold : C.muted);
    let cy = columnsTop + 12;
    for (const item of items) {
      if (cy > A4.height - M.bottom - 14) break;
      doc.circle(cx + 2.5, cy + 4.2, 1.3).fill(index === 2 ? C.gold : C.faint);
      font(doc, 'sans', 7.6, C.ink2);
      const remaining = A4.height - M.bottom - cy;
      doc.text(item, cx + 9, cy, { width: colW - 9, lineGap: 1.2, height: remaining, ellipsis: true });
      cy = doc.y + 3;
    }
  };
  const recovery = model.recovery.interruptions || model.recovery.resumes
    ? [`${plural(model.recovery.interruptions, 'interruption')}, ${model.recovery.resumes} resumed from checkpoint`, 'Completed specialist work was reused, not repeated.']
    : ['No interruptions recorded.'];
  if (shift.downtimeMs) recovery.push(`${formatDuration(shift.downtimeMs)} of downtime between heartbeat and resume.`);
  recovery.push(`Discovery stayed active until the ${shift.reason === 'duration_elapsed' ? 'scheduled deadline' : 'shift ended'}.`);
  column(0, 'Reliability', recovery);
  column(1, 'Limitations', model.limitations.slice(0, 3));
  column(2, 'Next actions', model.nextActions.slice(0, 3));
}

const order = (pr: ReportPr) => (pr.result === 'unresolved' ? 0 : pr.result === 'repaired' ? 1 : 2);
const reasonLine = (model: ReportModel) => ({ duration_elapsed: 'window complete', stop_requested: 'stopped by operator' } as Record<string, string>)[model.shift.reason ?? ''] ?? (model.shift.reason ?? 'ended').replace(/_/g, ' ');

/* ---------------------------------------------------------------------------------------------- engineering report */

function diffBlock(doc: Doc, patch: string) {
  const lines = patch.replace(/\n$/, '').split('\n');
  const size = 7, pad = 6, lineGap = 1.3;
  font(doc, 'mono', size);
  for (const raw of lines) {
    if (/^(index |--- |\+\+\+ )/.test(raw)) continue;
    const kind = raw.startsWith('diff --git') ? 'file' : raw.startsWith('@@') ? 'hunk' : raw.startsWith('+') ? 'add' : raw.startsWith('-') ? 'del' : 'ctx';
    const text = kind === 'file' ? raw.replace(/^diff --git a\/(\S+) b\/.*$/, '$1') : raw.replace(/\t/g, '  ') || ' ';
    font(doc, kind === 'file' ? 'monoMedium' : 'mono', size);
    const h = doc.heightOfString(text, { width: W - pad * 2, lineGap }) + 1.6;
    if (doc.y + h > A4.height - M.bottom) doc.addPage();
    const y = doc.y;
    const fill = { file: C.charcoal, hunk: C.infoSoft, add: C.okSoft, del: C.badSoft, ctx: C.surface }[kind];
    doc.rect(M.x, y, W, h).fill(fill);
    if (kind === 'add' || kind === 'del') doc.rect(M.x, y, 2, h).fill(kind === 'add' ? C.ok : C.bad);
    const color = { file: C.goldBright, hunk: C.info, add: C.ok, del: C.bad, ctx: C.ink2 }[kind];
    font(doc, kind === 'file' ? 'monoMedium' : 'mono', size, color).text(text, M.x + pad, y + 0.8, { width: W - pad * 2, lineGap });
    doc.y = y + h;
  }
  doc.y += 8;
}

function testsComparison(doc: Doc, pr: ReportPr) {
  ensure(doc, 74);
  const y = doc.y, w = (W - 30) / 2;
  const card = (x: number, title: string, runs: ReportPr['tests']['before'], tone: 'bad' | 'ok' | 'muted') => {
    doc.roundedRect(x, y, w, 58, 6).fill(tone === 'bad' ? C.badSoft : tone === 'ok' ? C.okSoft : C.surface);
    label(doc, title, x + 10, y + 9, w - 20, tone === 'bad' ? C.bad : tone === 'ok' ? C.ok : C.muted);
    if (!runs.length) { font(doc, 'sans', 9, C.muted).text(title.startsWith('After') && pr.result === 'healthy' ? 'No patch needed' : 'Not recorded', x + 10, y + 26, { width: w - 20 }); return; }
    const failed = runs.reduce((s, r) => s + r.failed, 0), total = runs.reduce((s, r) => s + r.total, 0);
    font(doc, 'semibold', 20, failed ? C.bad : C.ok);
    const numberW = doc.widthOfString(String(failed));
    inline(doc, String(failed), x + 10, y + 20);
    font(doc, 'sans', 8, C.ink2);
    inline(doc, `failing of ${total}  ·  ${runs.map((r) => `npm run ${r.script}: ${r.status}`).join(', ')}`, x + 16 + numberW, y + 28, { width: w - 26 - numberW, ellipsis: true });
    const bw = w - 20, passed = runs.reduce((s, r) => s + r.passed, 0);
    doc.roundedRect(x + 10, y + 46, bw, 4, 2).fill(C.line);
    if (total) doc.roundedRect(x + 10, y + 46, Math.max(2, (passed / total) * bw), 4, 2).fill(C.ok);
  };
  card(M.x, pr.result === 'healthy' ? 'Pull request head' : 'Before repair', pr.tests.before, pr.failingBeforeTotal ? 'bad' : 'ok');
  font(doc, 'sans', 14, C.faint).text('→', M.x + w + 9, y + 21, { lineBreak: false });
  card(M.x + w + 30, pr.result === 'unresolved' ? 'After candidate patch' : 'After repair', pr.tests.after, pr.tests.after.length ? (pr.failingAfterTotal ? 'bad' : 'ok') : 'muted');
  doc.y = y + 66;
  const inv = pr.tests.inventoryUnchanged;
  font(doc, 'sans', 7.8, inv ? C.ok : C.muted).text(inv === null ? 'Test inventory: only one test run recorded, so no before/after inventory comparison applies.'
    : inv ? `Test inventory unchanged: the same scripts and the same ${pr.tests.before.reduce((s, t) => s + t.total, 0)} tests ran before and after (fingerprint ${(pr.tests.before[0]?.inventory ?? '').slice(0, 16)}).`
    : 'Test inventory changed between runs: treat this result with caution.', M.x, doc.y, { width: W });
  doc.y += 6;
}

function prSection(doc: Doc, pr: ReportPr, index: number, options: RenderOptions) {
  doc.addPage();
  label(doc, `Pull request ${index} · ${pr.repository}`, M.x, doc.y, W, C.gold);
  doc.y += 11;
  const tone = pr.result === 'repaired' ? 'gold' : pr.result === 'healthy' ? 'ok' : 'bad';
  badge(doc, pr.result === 'repaired' ? 'Verified repair' : pr.result === 'healthy' ? 'Healthy' : 'Unresolved', M.x + W - 82, doc.y + 2, tone);
  font(doc, 'semibold', 15).text(`#${pr.number}  ${pr.title}`, M.x, doc.y, { width: W - 96 });
  doc.y += 5;
  facts(doc, [
    ['Pull request', `${pr.repository}#${pr.number}`, pr.url], ['Outcome', pr.reason],
    ['Base commit', pr.baseSha], ['Head commit', pr.headSha],
    ['Tywin run', pr.runId ?? 'none'], ['Attempts', `${pr.attempts} · job ${pr.jobId}`],
    ['Started', stamp(pr.startedAt)], ['Settled', stamp(pr.settledAt)],
  ]);
  doc.y += 4;
  if (pr.result === 'unresolved') {
    const top = doc.y;
    doc.roundedRect(M.x, top, W, 38, 5).fill(C.badSoft);
    font(doc, 'semibold', 8.6, C.bad);
    inline(doc, `Not repaired: ${pr.reason}.`, M.x + 10, top + 8, { width: W - 20, ellipsis: true });
    font(doc, 'sans', 7.8, C.ink2);
    inline(doc, 'This pull request has no verified patch. The evidence below is what was recorded before it stopped.', M.x + 10, top + 22, { width: W - 20, ellipsis: true });
    doc.y = top + 46;
  }
  subheading(doc, 'Tests');
  testsComparison(doc, pr);
  if (pr.failingBefore.length) {
    subheading(doc, pr.result === 'repaired' ? `Failing tests repaired (${pr.failingBeforeTotal})` : `Failing tests (${pr.failingBeforeTotal})`);
    if (pr.failingBefore.length < pr.failingBeforeTotal) paragraph(doc, `The first ${pr.failingBefore.length} of ${pr.failingBeforeTotal} failing tests were recorded by name; all ${pr.failingBeforeTotal} passed after the repair.`, { size: 7.6, color: C.muted });
    table(doc, [{ title: 'Test', width: W * 0.56 }, { title: 'Recorded failure', width: W * 0.44, mono: true }],
      pr.failingBefore.map((failure) => ({ cells: [failure.name, failure.error ?? '—'], colors: [C.ink, C.bad] })), { size: 7.4, rowGap: 3.4 });
  }
  if (pr.failingAfter.length) {
    subheading(doc, `Still failing after the patch (${pr.failingAfterTotal})`);
    table(doc, [{ title: 'Test', width: W * 0.56 }, { title: 'Recorded failure', width: W * 0.44, mono: true }],
      pr.failingAfter.map((failure) => ({ cells: [failure.name, failure.error ?? '—'], colors: [C.ink, C.bad] })), { size: 7.4, rowGap: 3.4 });
  }
  if (pr.result === 'healthy') {
    subheading(doc, 'Why no specialist ran');
    paragraph(doc, 'The original test suite passed on the pull request head in the sandbox, so Tywin skipped the Investigator, Repair Engineer and Reviewer. No model request was made for this pull request.');
  }
  if (pr.investigator) {
    subheading(doc, 'Investigator · root cause');
    paragraph(doc, pr.investigator.rootCause);
    if (pr.investigator.evidence.length) { font(doc, 'medium', 7.6, C.muted).text('Evidence', M.x, doc.y, { width: W }); doc.y += 2; bullets(doc, pr.investigator.evidence, C.ink2, 8.2); }
    if (pr.investigator.guidance) { font(doc, 'medium', 7.6, C.muted).text('Repair guidance', M.x, doc.y, { width: W }); doc.y += 2; paragraph(doc, pr.investigator.guidance, { size: 8.2 }); }
  }
  if (pr.repairEngineer) {
    subheading(doc, 'Repair Engineer · solution');
    paragraph(doc, pr.repairEngineer.edits.length
      ? `Proposed ${plural(pr.repairEngineer.edits.length, 'exact-text edit')} to ${[...new Set(pr.repairEngineer.edits.map((edit) => edit.path))].join(', ')}, checked against the policy's editable paths.`
      : 'Proposed no edits.');
  }
  if (pr.reviewer) {
    subheading(doc, `Reviewer · verdict: ${pr.reviewer.verdict}`);
    bullets(doc, pr.reviewer.findings, C.ink2, 8.2);
  }
  if (pr.diff) {
    subheading(doc, `Validated diff · ${plural(pr.diffStats!.files.length, 'file')} · +${pr.diffStats!.additions} −${pr.diffStats!.deletions}`);
    diffBlock(doc, pr.diff);
  }
  if (pr.specialists.length) {
    subheading(doc, 'Specialist sequence');
    table(doc, [{ title: 'Specialist', width: W * 0.26 }, { title: 'Attempt', width: W * 0.1 }, { title: 'Started', width: W * 0.2, mono: true },
      { title: 'Finished', width: W * 0.2, mono: true }, { title: 'Duration', width: W * 0.11 }, { title: 'Result', width: W * 0.13 }],
    pr.specialists.map((s) => ({ cells: [ROLE[s.role] ?? s.role, String(s.attempt), clock(s.startedAt), clock(s.finishedAt), s.durationMs === null ? '—' : formatDuration(s.durationMs), s.status],
      colors: [C.ink, C.ink2, C.ink2, C.ink2, C.ink2, s.status === 'succeeded' ? C.ok : C.bad] })));
  }
  subheading(doc, 'Execution record');
  facts(doc, [
    ['Model requests', pr.modelRequests.reserved ? `${pr.modelRequests.observed} observed · ${pr.modelRequests.reserved} charged` : 'None'],
    ['Checkpoints', pr.checkpoints.count ? `${pr.checkpoints.count} committed · last ${pr.checkpoints.lastPhase ?? '—'} at ${clock(pr.checkpoints.lastAt)}` : 'None recorded'],
    ['Recovery', pr.recovery.length ? pr.recovery.map((event) => `${event.kind.replace('.', ' ')} ${clock(event.at)}`).join(', ') : 'No interruption'],
    ['Publication', pr.publication ? `${pr.publication.state}${pr.publication.commitSha ? ` · ${short(pr.publication.commitSha)}` : ''}` : pr.result === 'repaired' ? 'Not published · patch unapplied' : 'Not applicable'],
    ...(pr.sonar ? [['SonarQube', `Baseline ${pr.sonar.baseline}${pr.sonar.gate ? ` · gate ${pr.sonar.gate}` : ''} · candidate ${pr.sonar.candidate.replace('_', ' ')}`] as [string, string]] : []),
    ['Validation', pr.result === 'repaired' ? 'Original tests passed on the patched copy' : pr.result === 'healthy' ? 'Original tests passed unchanged' : 'No passing validation'],
  ]);
  if (pr.risks.length || pr.actions.length) {
    subheading(doc, 'Remaining risks and recommended actions');
    bullets(doc, [...pr.risks, ...pr.actions]);
  }
  if (pr.evidence.length) {
    subheading(doc, 'Evidence');
    evidenceList(doc, pr.evidence, options);
  }
}

function evidenceList(doc: Doc, items: { label: string; path: string; sha256: string }[], options: RenderOptions) {
  for (const item of items) {
    ensure(doc, 14);
    const mapped = options.evidenceName ? options.evidenceName(item.path) : item.path;
    if (mapped === null) continue;
    const name = typeof mapped === 'string' ? mapped : mapped.name;
    const projection = typeof mapped !== 'string';
    const link = options.evidenceBaseUrl ? `${options.evidenceBaseUrl.replace(/\/$/, '')}/${name}` : undefined;
    const y = doc.y;
    font(doc, 'mono', 7, link ? C.info : C.ink2).text(name, M.x, y, { width: W * 0.58, link, underline: Boolean(link), lineBreak: false, ellipsis: true });
    font(doc, 'mono', 6.4, C.faint).text(projection ? `redacted copy · original sha256 ${item.sha256.slice(0, 16)}…` : `sha256 ${item.sha256.slice(0, 32)}…`,
      M.x + W * 0.6, y + 0.5, { width: W * 0.4, lineBreak: false });
    doc.y = y + 11;
  }
  doc.y += 4;
}

function closingSections(doc: Doc, model: ReportModel, options: RenderOptions) {
  const { shift, totals } = model;
  const healthy = model.prs.filter((pr) => pr.result === 'healthy');
  if (model.notSelected.length || model.notReached.length) {
    doc.addPage();
    heading(doc, 'Pull requests not repaired in this shift', 'Scope');
    if (model.notSelected.length) {
      paragraph(doc, 'Not selected: the shift was not authorized to repair these revisions, so they were not run. This is expected and is not a repair failure.');
      table(doc, [{ title: 'PR', width: W * 0.1, mono: true }, { title: 'Repository', width: W * 0.24 }, { title: 'Title', width: W * 0.42 }, { title: 'Reason', width: W * 0.24 }],
        model.notSelected.map((pr) => ({ cells: [`#${pr.number}`, pr.repository, pr.title, pr.reason], colors: [C.muted, C.ink2, C.ink, C.muted] })));
    }
    if (model.notReached.length) {
      subheading(doc, 'Authorized but not completed');
      table(doc, [{ title: 'PR', width: W * 0.1, mono: true }, { title: 'Repository', width: W * 0.24 }, { title: 'Title', width: W * 0.42 }, { title: 'Reason', width: W * 0.24 }],
        model.notReached.map((pr) => ({ cells: [`#${pr.number}`, pr.repository, pr.title, pr.reason], colors: [C.muted, C.ink2, C.ink, C.bad] })));
    }
  }
  doc.addPage();
  heading(doc, 'Execution timeline', 'Shift');
  facts(doc, [['Started', stamp(shift.startedAt)], ['Ended', stamp(shift.endedAt)], ['Unattended', formatDuration(shift.wallMs)], ['Ended because', reasonLine(model)],
    ['Window', formatDuration(shift.windowSeconds * 1000)], ['Authorization', { exact: 'Exact PR revisions', any: 'Any current revision', monitoring: 'Monitoring only' }[shift.authorization]]]);
  doc.y += 4;
  const events = model.timeline.length > 40 ? [...model.timeline.slice(0, 20), { at: '', text: `… ${model.timeline.length - 40} more events in events.jsonl …` }, ...model.timeline.slice(-20)] : model.timeline;
  table(doc, [{ title: 'Time (UTC)', width: W * 0.24, mono: true }, { title: 'Event', width: W * 0.76 }],
    events.map((event) => ({ cells: [event.at ? stamp(event.at) : '', event.text] })), { size: 7.6, rowGap: 3 });
  subheading(doc, 'Agent handoffs');
  table(doc, [{ title: 'PR', width: W * 0.09, mono: true }, { title: 'Investigator', width: W * 0.2 }, { title: 'Repair Engineer', width: W * 0.2 }, { title: 'Reviewer', width: W * 0.2 },
    { title: 'Total', width: W * 0.13 }, { title: 'Result', width: W * 0.18 }],
  model.prs.map((pr) => {
    const time = (role: string) => { const s = pr.specialists.find((item) => item.role === role); return s ? `${s.status === 'succeeded' ? 'succeeded' : s.status} · ${s.durationMs === null ? '—' : formatDuration(s.durationMs)}` : '—'; };
    const spent = pr.specialists.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
    return { cells: [`#${pr.number}`, time('investigator'), time('repair_engineer'), time('reviewer'), spent ? formatDuration(spent) : '—', pr.result === 'healthy' ? 'skipped (healthy)' : pr.reason] };
  }), { size: 7.4 });

  heading(doc, 'Model-budget efficiency', 'Cost');
  const budget = model.model;
  facts(doc, [['Charged', `${budget.charged} of ${budget.ceiling || 'unlimited'}`], ['Observed', `${budget.observed} requests reported by Tirion`],
    ['Per verified repair', totals.repaired ? (budget.charged / totals.repaired).toFixed(1) : '—'], ['Unreported attempts', String(budget.attemptsWithoutCount)]]);
  const max = Math.max(1, ...model.prs.map((pr) => pr.modelRequests.reserved));
  for (const pr of model.prs) {
    ensure(doc, 14);
    const y = doc.y;
    font(doc, 'mono', 7.4, C.muted).text(`#${pr.number}`, M.x, y, { width: 34, lineBreak: false });
    doc.roundedRect(M.x + 36, y + 2, W - 160, 6, 3).fill(C.surface);
    if (pr.modelRequests.reserved) doc.roundedRect(M.x + 36, y + 2, Math.max(3, (pr.modelRequests.reserved / max) * (W - 160)), 6, 3).fill(C.goldBright);
    font(doc, 'sans', 7.6, C.ink2).text(pr.modelRequests.reserved ? `${pr.modelRequests.observed} observed / ${pr.modelRequests.reserved} charged` : 'no model request', M.x + W - 118, y, { width: 118, align: 'right', lineBreak: false });
    doc.y = y + 13;
  }
  doc.y += 6;

  heading(doc, 'Monitoring continuity and reliability', 'Operations');
  facts(doc, [['Discovery polls', `${shift.polls.count} · every ${formatDuration(shift.limits.discoverySeconds * 1000)}`], ['Poll errors', String(shift.polls.errors)],
    ['First poll', stamp(shift.polls.firstAt)], ['Last poll', stamp(shift.polls.lastAt)], ['Longest gap', shift.polls.maxGapMs === null ? '—' : formatDuration(shift.polls.maxGapMs)],
    ['Execution', formatDuration(shift.executionMs)], ['Monitoring', formatDuration(shift.idleMs)], ['Downtime', formatDuration(shift.downtimeMs)],
    ['Interruptions', String(model.recovery.interruptions)], ['Resumed', String(model.recovery.resumes)]]);
  if (model.recovery.events.length) table(doc, [{ title: 'Time (UTC)', width: W * 0.26, mono: true }, { title: 'Recovery event', width: W * 0.5 }, { title: 'PR', width: W * 0.24 }],
    model.recovery.events.map((event) => ({ cells: [stamp(event.at), event.kind, event.pr ? `#${event.pr}` : '—'] })));
  if (healthy.length) {
    subheading(doc, 'Healthy pull requests');
    paragraph(doc, `${plural(healthy.length, 'pull request')} (${healthy.map((pr) => `#${pr.number}`).join(', ')}) passed the original tests on their head commit, so no specialist ran and no model request was made.`);
  }
  heading(doc, 'Limitations', 'Honesty');
  bullets(doc, [...model.limitations, 'Times are taken from persisted event timestamps; specialist durations are wall-clock time of each attempt.']);

  heading(doc, 'Audit and evidence references', 'Evidence');
  paragraph(doc, `This report was generated from the persisted Morning Brief (brief.json, sha256 ${model.source.briefSha256}) and the run artifacts below. It quotes test names and the first line of each recorded failure with machine paths removed; full test output, databases and raw model handoffs are cited, not reproduced.`, { size: 7.8, color: C.muted });
  evidenceList(doc, model.prs.flatMap((pr) => pr.evidence.map((item) => ({ ...item, label: `#${pr.number} ${item.label}` }))), options);
  if (model.prs.some((pr) => pr.tests.before.length)) {
    subheading(doc, 'Appendix · test inventories');
    table(doc, [{ title: 'PR', width: W * 0.09, mono: true }, { title: 'Script', width: W * 0.14, mono: true }, { title: 'Before', width: W * 0.15 }, { title: 'After', width: W * 0.15 },
      { title: 'Inventory fingerprint', width: W * 0.47, mono: true }],
    model.prs.flatMap((pr) => pr.tests.before.map((run, index) => {
      const after = pr.tests.after[index];
      return { cells: [`#${pr.number}`, run.script, `${run.passed}/${run.total} passing`, after ? `${after.passed}/${after.total} passing` : '—', run.inventory ?? 'not recorded'] };
    })), { size: 7.2 });
  }
}

/* ---------------------------------------------------------------------------------------------- entry points */

const collect = (doc: Doc) => new Promise<Buffer>((resolve, reject) => {
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);
});

export async function renderExecutivePdf(model: ReportModel): Promise<Buffer> {
  const doc = createDoc(model, `Tywin Morning Brief · ${longDate(model.shift.endedAt ?? model.shift.startedAt)}`);
  const output = collect(doc);
  renderExecutivePage(doc, model);
  if (doc.bufferedPageRange().count !== 1) throw new Error('executive_brief_overflow');
  chrome(doc, model, 'Morning Brief');
  doc.end();
  return output;
}

export async function renderEngineeringPdf(model: ReportModel, options: RenderOptions = {}): Promise<Buffer> {
  const doc = createDoc(model, `Tywin Engineering Report · ${longDate(model.shift.endedAt ?? model.shift.startedAt)}`);
  const output = collect(doc);
  renderExecutivePage(doc, model);
  const ordered = model.prs.slice().sort((a, b) => order(a) - order(b) || a.repository.localeCompare(b.repository) || a.number - b.number);
  ordered.filter((pr) => pr.result !== 'healthy' || pr.failingBefore.length).forEach((pr, index) => prSection(doc, pr, index + 1, options));
  const healthy = ordered.filter((pr) => pr.result === 'healthy' && !pr.failingBefore.length);
  healthy.forEach((pr, index) => prSection(doc, pr, ordered.length - healthy.length + index + 1, options));
  closingSections(doc, model, options);
  chrome(doc, model, 'Engineering Report');
  doc.end();
  return output;
}
