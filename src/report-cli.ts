/**
 * npm run report -- <shift-id> [--out <dir>] [--evidence-base-url <url>] [--evidence-layout export] [--summary]
 *
 * The state root is TYWIN_STATE_ROOT, or the current folder, as for Tywin's other CLIs.
 * --out <dir>               write here instead of the shift directory; must be inside the current folder and outside .tywin
 * --evidence-layout export  link evidence as laid out by scripts/export-evidence.py (run-<id>/result.json, ...)
 * --summary                 also write summary.json (every number in the PDFs) next to them
 *
 * (Re)generates the Morning Report PDFs for a finished shift from persisted evidence. Makes no model
 * request, sends no notification and never edits the brief. With --out the shift directory is not written.
 */
import { writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { shiftHistory } from './api-artifacts.ts';
import { buildReportModel, reportSummary } from './report-model.ts';
import { writeReports } from './reports.ts';
import type { RenderOptions } from './report-pdf.ts';

const usage = 'Usage: [TYWIN_STATE_ROOT=<root>] npm run report -- <shift-id> [--out <dir>] [--evidence-base-url <https-url>] [--evidence-layout export] [--summary]';

/** Output folders are confined to the current folder, and never inside Tywin's own state. */
function outputDirectory(value: string, cwd: string) {
  const base = resolve(cwd);
  const target = resolve(base, value);
  if (!target.startsWith(base + sep) || target === join(base, '.tywin') || target.startsWith(join(base, '.tywin') + sep)) throw new Error('invalid_output_directory');
  return target;
}

/** The public layout written by scripts/export-evidence.py: verbatim diffs and events, a redacted result.json, no checkpoints. */
export const exportLayout: NonNullable<RenderOptions['evidenceName']> = (path) => {
  const match = /^\.tywin\/(run-[0-9a-f-]+)\/(report\.json|repair\.diff|events\.jsonl|checkpoints\.jsonl)$/.exec(path);
  if (!match) return null;
  const [, run, file] = match;
  return file === 'report.json' ? { name: `${run}/result.json`, projection: true } : file === 'checkpoints.jsonl' ? null : `${run}/${file}`;
};

export async function reportCli(args: string[], io: { log(line: string): void; error(line: string): void } = console,
    env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): Promise<number> {
  try {
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
      out: { type: 'string' }, 'evidence-base-url': { type: 'string' }, 'evidence-layout': { type: 'string' }, summary: { type: 'boolean' } } });
    const [shiftId, ...extra] = positionals;
    if (!shiftId || extra.length) throw new Error('usage');
    const base = values['evidence-base-url'];
    if (base !== undefined && !/^https:\/\/[^\s"'<>()]+$/.test(base)) throw new Error('invalid_evidence_base_url');
    if (!/^shift-[0-9a-f-]{36}$/.test(shiftId)) throw new Error('invalid_shift_id');
    const root = resolve(env.TYWIN_STATE_ROOT ?? cwd);
    // The shift is looked up among the shifts that exist; its id comes from the state, not the argument.
    const state = shiftHistory(root).find((item) => item.id === shiftId);
    if (!state) throw new Error('shift_not_found');
    if (state.endedAt === undefined) throw new Error('shift_not_ended');
    const layout = values['evidence-layout'];
    if (layout !== undefined && layout !== 'export') throw new Error('invalid_evidence_layout');
    if (values.summary && !values.out) throw new Error('summary_requires_out');
    const outDir = values.out === undefined ? undefined : outputDirectory(values.out, cwd);
    const status = await writeReports(root, state.id, { outDir, evidenceBaseUrl: base, ...(layout ? { evidenceName: exportLayout } : {}) });
    for (const file of Object.values(status.files)) io.log(`${file.name}  ${file.pages} page${file.pages === 1 ? '' : 's'}  ${file.bytes} bytes  sha256 ${file.sha256}`);
    if (status.state !== 'ready') throw new Error(status.error ?? 'report_render_failed');
    if (values.summary) {
      writeFileSync(join(outDir!, 'summary.json'), `${JSON.stringify(reportSummary(buildReportModel(root, state.id)), null, 2)}\n`);
      io.log('summary.json');
    }
    io.error(`Tywin report: ready (${outDir ?? `.tywin/shifts/${state.id}`})`);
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
