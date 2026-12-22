import { ArrowRight, Check, ChevronDown, ChevronRight, Copy, Download, ShieldCheck } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import type { Diagnosis, Edit, JobDetail, Review, TestResult } from '../api/types.ts';
import { parseDiff, type DiffFile } from '../lib/diff.ts';
import { parseFailure } from '../lib/failures.ts';
import { RoleAvatar, roleIdentity } from './roles.tsx';
import { Badge, Button, EASE, EmptyState, Label, Mono, cx } from './ui.tsx';
import AIStackTrace from './vendor/ai-stack-trace.tsx';
import { CodeBlock } from './vendor/code-block.tsx';

/* ----------------------------------------------------------------------------------------------
 * Before / after test results
 * -------------------------------------------------------------------------------------------- */

const STATUS_TONE = { passed: 'ok', failed: 'bad', unavailable: 'muted' } as const;

function TestColumn({ title, result }: { title: string; result: TestResult | undefined }) {
  if (!result) {
    return (
      <div className="rounded-lg border border-dashed border-line px-4 py-3.5">
        <Label>{title}</Label>
        <p className="mt-2 text-xs text-ink-3">Not recorded</p>
      </div>
    );
  }
  const passed = result.total - result.failed - result.pending;
  return (
    <div className={cx('rounded-lg border bg-canvas/50 px-4 py-3.5', result.status === 'failed' ? 'border-bad/20' : result.status === 'passed' ? 'border-ok/20' : 'border-line')}>
      <div className="flex items-center justify-between">
        <Label>{title}</Label>
        <Badge tone={STATUS_TONE[result.status]} dot>{result.status}</Badge>
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <span className={cx('tabular text-[28px] font-semibold leading-none tracking-[-0.03em]', result.failed ? 'text-bad' : 'text-ok')}>{result.failed}</span>
        <span className="text-xs text-ink-3">failing of {result.total}</span>
      </div>
      <div className="mt-3 flex h-1 overflow-hidden rounded-full bg-line" aria-hidden>
        {result.total > 0 && <>
          <motion.div className="bg-ok/70" initial={{ width: 0 }} animate={{ width: `${(passed / result.total) * 100}%` }} transition={{ duration: 0.6, ease: EASE }} />
          <motion.div className="bg-bad/80" initial={{ width: 0 }} animate={{ width: `${(result.failed / result.total) * 100}%` }} transition={{ duration: 0.6, ease: EASE }} />
          <div className="bg-ink-4" style={{ width: `${(result.pending / result.total) * 100}%` }} />
        </>}
      </div>
      <div className="mt-2 text-2xs text-ink-4">{passed} passed · {result.pending} pending · exit {result.exitCode ?? 'none'}</div>
    </div>
  );
}

/** One recorded failing test. Expands to an AI Stack Trace built from the recorded error and frames. */
function FailureItem({ text, script }: { text: string; script: string }) {
  const [open, setOpen] = useState(false);
  const failure = parseFailure(text);
  const expandable = failure.error !== null || failure.frames.length > 0;
  return (
    <li className="rounded-md">
      <button type="button" disabled={!expandable} aria-expanded={expandable ? open : undefined} onClick={() => setOpen(!open)}
        className={cx('flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors', expandable && 'hover:bg-hover')}>
        <span className="mt-0.5 text-[11px] text-bad" aria-hidden>✕</span>
        <span className="min-w-0 flex-1">
          <span className="block break-words font-mono text-[11.5px] text-ink-2">{failure.test}</span>
          {failure.error && <span className="mt-0.5 block truncate font-mono text-2xs text-ink-4">{failure.error.name}: {failure.error.message}</span>}
        </span>
        {expandable && <ChevronRight className={cx('mt-0.5 size-3.5 shrink-0 text-ink-4 transition-transform', open && 'rotate-90')} aria-hidden />}
      </button>
      <AnimatePresence initial={false}>
        {open && failure.error && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden">
            <div className="py-2 pl-6"><AIStackTrace className="max-w-none" tool={`npm run ${script}`} error={failure.error} frames={failure.frames} /></div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

function FailureList({ failures, stage, script, failed }: { failures: string[]; stage: string; script: string; failed: number }) {
  const [open, setOpen] = useState(false);
  if (failures.length === 0) return null;
  const shown = open ? failures : failures.slice(0, 4);
  return (
    <div className="mt-4">
      <div className="mb-1.5 px-2 text-2xs uppercase tracking-[0.08em] text-ink-4">{failures.length} failing test{failures.length === 1 ? '' : 's'} {stage}
        {failed > failures.length && <span className="normal-case tracking-normal"> · first {failures.length} of {failed} recorded</span>}</div>
      <ul className="space-y-0.5">{shown.map((failure, index) => <FailureItem key={index} text={failure} script={script} />)}</ul>
      {failures.length > 4 && (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1.5 flex items-center gap-1 px-2 text-2xs text-ink-3 hover:text-ink-2">
          <ChevronDown className={cx('size-3 transition-transform', open && 'rotate-180')} />
          {open ? 'Show fewer' : `Show all ${failures.length} failures ${stage}`}
        </button>
      )}
    </div>
  );
}

export function TestComparison({ baseline, validation }: { baseline: TestResult[]; validation: TestResult[] }) {
  const scripts = [...new Set([...baseline.map((test) => test.script), ...validation.map((test) => test.script)])];
  if (scripts.length === 0) {
    return <EmptyState title="No test results recorded">Test results appear once the run has executed the policy test scripts.</EmptyState>;
  }
  return (
    <div className="space-y-6 p-5">
      {scripts.map((script) => {
        const before = baseline.find((test) => test.script === script);
        const after = validation.find((test) => test.script === script);
        const sameInventory = before && after && before.inventory && before.inventory === after.inventory;
        const eliminated = before && after ? Math.max(0, before.failed - after.failed) : null;
        return (
          <div key={script}>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Mono className="text-ink">npm run {script}</Mono>
              {sameInventory && <Badge tone="muted" title={`Test inventory ${before.inventory}`}><Check className="size-3" /> Same test inventory</Badge>}
              {eliminated !== null && before!.failed > 0 && (
                <span className={cx('ml-auto text-xs', after!.failed === 0 ? 'text-ok' : 'text-ink-3')}>
                  {after!.failed === 0 ? `All ${before!.failed} failures eliminated` : `Eliminated ${eliminated} of ${before!.failed} failures`}
                </span>
              )}
            </div>
            <div className="grid items-center gap-3 md:grid-cols-[1fr_auto_1fr]">
              <TestColumn title="Before repair" result={before} />
              <ArrowRight className="mx-auto hidden size-4 text-ink-4 md:block" />
              <TestColumn title="After repair" result={after} />
            </div>
            {before && <FailureList failures={before.failures} stage="before repair" script={script} failed={before.failed} />}
            {after && <FailureList failures={after.failures} stage="after repair" script={script} failed={after.failed} />}
          </div>
        );
      })}
    </div>
  );
}

/* ----------------------------------------------------------------------------------------------
 * Agent findings (specialist handoffs). All content is untrusted model output: text only.
 * -------------------------------------------------------------------------------------------- */

type Finding = JobDetail['findings'][number];

function editsOf(output: Finding['output']): Edit[] | null {
  // The contract types this as { edits }, but persisted handoffs store the edit array directly.
  if (Array.isArray(output)) return output as Edit[];
  if (output && typeof output === 'object' && Array.isArray((output as { edits?: unknown }).edits)) return (output as { edits: Edit[] }).edits;
  return null;
}

function EditLines({ edit }: { edit: Edit }) {
  return (
    <pre className="overflow-x-auto py-1.5 font-mono text-[11.5px] leading-[1.6]">
      {edit.before.split('\n').map((line, index) => <div key={`b${index}`} className="bg-bad-soft px-3 text-bad/90">- {line}</div>)}
      {edit.after.split('\n').map((line, index) => <div key={`a${index}`} className="bg-ok-soft px-3 text-ok">+ {line}</div>)}
    </pre>
  );
}

function editText(edit: Edit) {
  return [...edit.before.split('\n').map((line) => `- ${line}`), ...edit.after.split('\n').map((line) => `+ ${line}`)].join('\n');
}

function FindingBody({ finding }: { finding: Finding }) {
  const edits = editsOf(finding.output);
  if (finding.role === 'investigator' && finding.output && !edits) {
    const diagnosis = finding.output as Partial<Diagnosis>;
    return (
      <div className="space-y-3 text-[13px] leading-relaxed">
        {diagnosis.rootCause && <div><Label>Root cause</Label><p className="mt-1 text-ink">{diagnosis.rootCause}</p></div>}
        {!!diagnosis.evidence?.length && (
          <div><Label>Evidence</Label>
            <ul className="mt-1 space-y-1">{diagnosis.evidence.map((item, index) => <li key={index} className="flex gap-2 text-ink-2"><span className="text-ink-4">—</span>{item}</li>)}</ul>
          </div>
        )}
        {diagnosis.repairGuidance && <div><Label>Repair guidance</Label><p className="mt-1 text-ink-2">{diagnosis.repairGuidance}</p></div>}
      </div>
    );
  }
  if (edits) {
    return edits.length === 0
      ? <p className="text-xs text-ink-3">No edits proposed.</p>
      : (
        <div className="space-y-2.5">
          <p className="text-xs text-ink-3">{edits.length} proposed edit{edits.length === 1 ? '' : 's'}, enforced against the policy's editable paths.</p>
          <CodeBlock alwaysShowTabs copyLabel="Copy proposed edit" tabs={edits.map((edit) => ({ label: edit.path, code: editText(edit) }))}
            render={(tab) => { const edit = edits.find((entry) => entry.path === tab.label)!; return <EditLines edit={edit} />; }} />
        </div>
      );
  }
  if (finding.role === 'reviewer' && finding.output) {
    const review = finding.output as Partial<Review>;
    return (
      <div className="space-y-3 text-[13px] leading-relaxed">
        <Badge tone={review.verdict === 'approve' ? 'ok' : 'bad'} dot>Verdict: {review.verdict ?? 'unknown'}</Badge>
        {!!review.findings?.length && (
          <ul className="space-y-1.5">{review.findings.map((item, index) => <li key={index} className="flex gap-2 text-ink-2"><span className="text-ink-4">—</span>{item}</li>)}</ul>
        )}
      </div>
    );
  }
  return <pre className="overflow-x-auto font-mono text-[11.5px] text-ink-3">{JSON.stringify(finding.output, null, 2)}</pre>;
}

function findingSummary(finding: Finding): string {
  const edits = editsOf(finding.output);
  if (edits) return `${edits.length} edit${edits.length === 1 ? '' : 's'} · ${[...new Set(edits.map((edit) => edit.path))].join(', ')}`;
  if (finding.role === 'reviewer') return `Verdict ${(finding.output as Partial<Review>)?.verdict ?? 'unknown'}`;
  const rootCause = (finding.output as Partial<Diagnosis>)?.rootCause;
  return rootCause ? rootCause.slice(0, 110) + (rootCause.length > 110 ? '…' : '') : 'Handoff recorded';
}

function FindingCard({ finding, last }: { finding: Finding; last: boolean }) {
  const [open, setOpen] = useState(true);
  const identity = roleIdentity(finding.role);
  return (
    <li className="relative grid grid-cols-[28px_1fr] gap-3 px-5 py-3.5">
      {!last && <span className="absolute top-11 bottom-0 left-[33px] w-px bg-line" aria-hidden />}
      <RoleAvatar role={finding.role} />
      <div className="min-w-0">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="group flex w-full items-center gap-2 text-left">
          <span className={cx('text-[13px] font-medium', identity.text)}>{identity.label}</span>
          <span className="text-2xs text-ink-4">attempt {finding.attempt}</span>
          {!open && <span className="min-w-0 flex-1 truncate text-xs text-ink-3">{findingSummary(finding)}</span>}
          <ChevronDown className={cx('ml-auto size-3.5 shrink-0 text-ink-4 transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden">
              <div className="pt-2.5"><FindingBody finding={finding} /></div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </li>
  );
}

export function Findings({ findings }: { findings: JobDetail['findings'] }) {
  if (findings.length === 0) {
    return (
      <EmptyState title="No specialist handoffs">
        Specialists only run when the baseline tests fail. A healthy revision, or a run that stopped before investigation, has no findings.
      </EmptyState>
    );
  }
  return <ol className="relative py-1">{findings.map((finding, index) => <FindingCard key={`${finding.role}-${index}`} finding={finding} last={index === findings.length - 1} />)}</ol>;
}

/* ----------------------------------------------------------------------------------------------
 * Verified diff, in a Cult Code Block with one tab per file
 * -------------------------------------------------------------------------------------------- */

const LINE_STYLE = {
  add: 'bg-ok-soft text-ok',
  del: 'bg-bad-soft text-bad/90',
  context: 'text-ink-2',
  hunk: 'bg-info-soft/60 text-info',
  meta: 'text-ink-4',
} as const;

function fileText(file: DiffFile): string {
  return file.lines.map((line) => (line.type === 'add' ? `+${line.text}` : line.type === 'del' ? `-${line.text}` : line.type === 'context' ? ` ${line.text}` : line.text)).join('\n');
}

function FileLines({ file }: { file: DiffFile }) {
  return (
    <table className="w-full border-collapse font-mono text-[12px] leading-[1.65]">
      <tbody>
        {file.lines.map((line, index) => (
          <tr key={index} className={LINE_STYLE[line.type]}>
            <td className="w-10 select-none border-r border-line/60 pr-2 text-right text-ink-4">{line.oldNumber ?? ''}</td>
            <td className="w-10 select-none border-r border-line/60 pr-2 text-right text-ink-4">{line.newNumber ?? ''}</td>
            <td className="w-5 select-none text-center">{line.type === 'add' ? '+' : line.type === 'del' ? '−' : ''}</td>
            <td className="whitespace-pre pr-4">{line.text}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DiffViewer({ patch, downloadHref }: { patch: string; downloadHref: string }) {
  const [copied, setCopied] = useState(false);
  const files = parseDiff(patch);
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const tabs = files.map((file, index) => ({ label: `${file.newPath || file.oldPath || `file ${index + 1}`}  +${file.additions} −${file.deletions}`, code: fileText(file), index }));
  return (
    <div className="space-y-3 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone="gold"><ShieldCheck className="size-3" /> Verified against a passing validation run</Badge>
        <span className="text-xs text-ink-3">{files.length} file{files.length === 1 ? '' : 's'} · <span className="text-ok">+{additions}</span> <span className="text-bad">−{deletions}</span> · not applied</span>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            onClick={() => { void navigator.clipboard?.writeText(patch).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1_500); }); }}>
            {copied ? 'Copied' : 'Copy patch'}
          </Button>
          <a href={downloadHref} download="repair.diff"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-raised px-2.5 text-xs text-ink transition-colors hover:border-line-strong hover:bg-hover">
            <Download className="size-3.5" /> repair.diff
          </a>
        </div>
      </div>
      {files.length > 0 && (
        <CodeBlock alwaysShowTabs copyLabel="Copy file diff" tabs={tabs}
          render={(tab) => <FileLines file={files[tabs.findIndex((entry) => entry.label === tab.label)] ?? files[0]!} />} />
      )}
    </div>
  );
}
