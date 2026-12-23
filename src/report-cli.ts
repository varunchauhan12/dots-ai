/**
 * npm run report -- <shift-id> [--state <root>] [--out <dir>] [--evidence-base-url <url>] [--evidence-layout export] [--summary]
 *
 * --evidence-layout export  link evidence as laid out by scripts/export-evidence.py (run-<id>/result.json, ...)
 * --summary                 also write summary.json (every number in the PDFs) next to them
 *
 * (Re)generates the Morning Report PDFs for a finished shift from persisted evidence. Makes no model
 * request, sends no notification and never edits the brief. With --out the shift directory is not written.
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { shiftState } from './api-artifacts.ts';
import { buildReportModel, reportSummary } from './report-model.ts';
import { writeReports } from './reports.ts';
import type { RenderOptions } from './report-pdf.ts';

const usage = 'Usage: npm run report -- <shift-id> [--state <root>] [--out <dir>] [--evidence-base-url <https-url>] [--evidence-layout export] [--summary]';

/** The public layout written by scripts/export-evidence.py: verbatim diffs and events, a redacted result.json, no checkpoints. */
export const exportLayout: NonNullable<RenderOptions['evidenceName']> = (path) => {
  const match = /^\.tywin\/(run-[0-9a-f-]+)\/(report\.json|repair\.diff|events\.jsonl|checkpoints\.jsonl)$/.exec(path);
  if (!match) return null;
  const [, run, file] = match;
  return file === 'report.json' ? { name: `${run}/result.json`, projection: true } : file === 'checkpoints.jsonl' ? null : `${run}/${file}`;
};

export async function reportCli(args: string[], io: { log(line: string): void; error(line: string): void } = console,
    env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
      state: { type: 'string' }, out: { type: 'string' }, 'evidence-base-url': { type: 'string' }, 'evidence-layout': { type: 'string' }, summary: { type: 'boolean' } } });
    const [shiftId, ...extra] = positionals;
    if (!shiftId || extra.length) throw new Error('usage');
    const base = values['evidence-base-url'];
    if (base !== undefined && !/^https:\/\/[^\s"'<>()]+$/.test(base)) throw new Error('invalid_evidence_base_url');
    const root = resolve(values.state ?? env.TYWIN_STATE_ROOT ?? process.cwd());
    const state = shiftState(root, shiftId);
    if (state.endedAt === undefined) throw new Error('shift_not_ended');
    const layout = values['evidence-layout'];
    if (layout !== undefined && layout !== 'export') throw new Error('invalid_evidence_layout');
    if (values.summary && !values.out) throw new Error('summary_requires_out');
    const outDir = values.out ? resolve(values.out) : undefined;
    const status = await writeReports(root, shiftId, { outDir, evidenceBaseUrl: base, ...(layout ? { evidenceName: exportLayout } : {}) });
    for (const file of Object.values(status.files)) io.log(`${file.name}  ${file.pages} page${file.pages === 1 ? '' : 's'}  ${file.bytes} bytes  sha256 ${file.sha256}`);
    if (status.state !== 'ready') throw new Error(status.error ?? 'report_render_failed');
    if (values.summary) {
      writeFileSync(join(outDir!, 'summary.json'), `${JSON.stringify(reportSummary(buildReportModel(root, shiftId)), null, 2)}\n`);
      io.log('summary.json');
    }
    io.error(`Tywin report: ready (${outDir ?? `.tywin/shifts/${shiftId}`})`);
    return 0;
  } catch (error) {
    const code = error instanceof Error ? error.message : 'report_failed';
    if (code === 'usage' || (error as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS')) { io.error(usage); return 2; }
    io.error(`Tywin report: ${/^[a-z_]+$/.test(code) ? code : 'report_failed'}`);
    return 1;
  }
}

/* c8 ignore next */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await reportCli(process.argv.slice(2));
