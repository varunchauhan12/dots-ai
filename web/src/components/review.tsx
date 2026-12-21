import { ArrowRight, Check, ChevronDown, Copy, Download, FileCode2, Search, ShieldCheck, Wrench } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Diagnosis, Edit, JobDetail, Review, TestResult } from '../api/types.ts';
import { parseDiff, type DiffFile } from '../lib/diff.ts';
import { ROLE_LABELS } from '../lib/events.ts';
import { Badge, Button, EmptyState, Label, Mono, cx } from './ui.tsx';

/* ----------------------------------------------------------------------------------------------
 * Before / after test results
 * -------------------------------------------------------------------------------------------- */

const STATUS_TONE = { passed: 'ok', failed: 'bad', unavailable: 'muted' } as const;

function TestColumn({ title, result }: { title: string; result: TestResult | undefined }) {
  if (!result) {
    return (
      <div className="rounded-md border border-dashed border-line px-4 py-3.5">
        <Label>{title}</Label>
        <p className="mt-2 text-xs text-ink-3">Not recorded</p>
      </div>
    );
  }
  const passed = result.total - result.failed - result.pending;
  return (
    <div className={cx('rounded-md border px-4 py-3.5', result.status === 'failed' ? 'border-bad/25' : result.status === 'passed' ? 'border-ok/25' : 'border-line')}>
      <div className="flex items-center justify-between">
        <Label>{title}</Label>
        <Badge tone={STATUS_TONE[result.status]} dot>{result.status}</Badge>
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <span className={cx('tabular text-[26px] font-semibold leading-none tracking-[-0.03em]', result.failed ? 'text-bad' : 'text-ok')}>{result.failed}</span>
        <span className="text-xs text-ink-3">failing of {result.total}</span>
      </div>
      <div className="mt-3 flex h-1 overflow-hidden rounded-full bg-line" aria-hidden>
        {result.total > 0 && <>
          <div className="bg-ok/70" style={{ width: `${(passed / result.total) * 100}%` }} />
          <div className="bg-bad/80" style={{ width: `${(result.failed / result.total) * 100}%` }} />
          <div className="bg-ink-4" style={{ width: `${(result.pending / result.total) * 100}%` }} />
        </>}
      </div>
      <div className="mt-2 text-2xs text-ink-3">{passed} passed · {result.pending} pending · exit {result.exitCode ?? 'none'}</div>
    </div>
  );
}

function FailureList({ failures, stage }: { failures: string[]; stage: string }) {
  const [open, setOpen] = useState(false);
  if (failures.length === 0) return null;
  const shown = open ? failures : failures.slice(0, 4);
  return (
    <div className="mt-3">
      <div className="mb-1 text-2xs text-ink-4">{failures.length} failing test{failures.length === 1 ? '' : 's'} {stage}</div>
      <ul className="space-y-1">
        {shown.map((failure, index) => (
          <li key={index} className="truncate font-mono text-[11.5px] text-ink-3" title={failure}>
            <span className="text-bad">✕</span> {failure}
          </li>
        ))}
      </ul>
      {failures.length > 4 && (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1.5 flex items-center gap-1 text-2xs text-ink-3 hover:text-ink-2">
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
    <div className="space-y-5 p-5">
      {scripts.map((script) => {
        const before = baseline.find((test) => test.script === script);
        const after = validation.find((test) => test.script === script);
        const sameInventory = before && after && before.inventory && before.inventory === after.inventory;
        return (
          <div key={script}>
            <div className="mb-2.5 flex items-center gap-2">
              <Mono className="text-ink">npm run {script}</Mono>
              {sameInventory && (
                <Badge tone="muted" title={`Test inventory ${before.inventory}`}><Check className="size-3" /> Same test inventory</Badge>
              )}
            </div>
            <div className="grid items-center gap-3 md:grid-cols-[1fr_auto_1fr]">
              <TestColumn title="Before repair" result={before} />
              <ArrowRight className="mx-auto hidden size-4 text-ink-4 md:block" />
              <TestColumn title="After repair" result={after} />
            </div>
            {before && <FailureList failures={before.failures} stage="before repair" />}
            {after && <FailureList failures={after.failures} stage="after repair" />}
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

function EditBlock({ edit }: { edit: Edit }) {
  return (
    <div className="overflow-hidden rounded-md border border-line">
      <div className="flex items-center gap-2 border-b border-line bg-raised px-3 py-1.5">
        <FileCode2 className="size-3.5 text-ink-4" />
        <Mono className="text-ink-2">{edit.path}</Mono>
      </div>
      <pre className="overflow-x-auto bg-canvas py-1.5 font-mono text-[11.5px] leading-[1.6]">
        {edit.before.split('\n').map((line, index) => <div key={`b${index}`} className="bg-bad-soft px-3 text-bad/90">- {line}</div>)}
        {edit.after.split('\n').map((line, index) => <div key={`a${index}`} className="bg-ok-soft px-3 text-ok">+ {line}</div>)}
      </pre>
    </div>
  );
}

const ROLE_ICON: Record<string, ReactNode> = {
  investigator: <Search className="size-3.5" />,
  repair_engineer: <Wrench className="size-3.5" />,
  reviewer: <ShieldCheck className="size-3.5" />,
};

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
      : <div className="space-y-2.5"><p className="text-xs text-ink-3">{edits.length} proposed edit{edits.length === 1 ? '' : 's'}, enforced against the policy's editable paths.</p>{edits.map((edit, index) => <EditBlock key={index} edit={edit} />)}</div>;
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

export function Findings({ findings }: { findings: JobDetail['findings'] }) {
  if (findings.length === 0) {
    return (
      <EmptyState title="No specialist handoffs">
        Specialists only run when the baseline tests fail. A healthy revision, or a run that stopped before investigation, has no findings.
      </EmptyState>
    );
  }
  return (
    <ol className="relative">
      {findings.map((finding, index) => (
        <li key={`${finding.role}-${index}`} className="relative grid grid-cols-[28px_1fr] gap-3 px-5 py-4">
          {index < findings.length - 1 && <span className="absolute top-11 bottom-0 left-[33px] w-px bg-line" aria-hidden />}
          <span className="grid size-7 place-items-center rounded-md border border-gold-line bg-gold-soft text-gold">{ROLE_ICON[finding.role]}</span>
          <div className="min-w-0">
            <div className="mb-2.5 flex items-center gap-2">
              <span className="text-[13px] font-medium text-ink">{ROLE_LABELS[finding.role] ?? finding.role}</span>
              <span className="text-2xs text-ink-4">attempt {finding.attempt}</span>
            </div>
            <FindingBody finding={finding} />
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ----------------------------------------------------------------------------------------------
 * Verified diff
 * -------------------------------------------------------------------------------------------- */

const LINE_STYLE = {
  add: 'bg-ok-soft text-ok',
  del: 'bg-bad-soft text-bad/90',
  context: 'text-ink-2',
  hunk: 'bg-info-soft/60 text-info',
  meta: 'text-ink-4',
} as const;

function FileDiff({ file }: { file: DiffFile }) {
  return (
    <div className="overflow-hidden rounded-md border border-line">
      <div className="flex items-center gap-2 border-b border-line bg-raised px-3 py-2">
        <FileCode2 className="size-3.5 text-ink-4" />
        <Mono className="text-ink">{file.newPath || file.oldPath}</Mono>
        <span className="ml-auto flex gap-2 font-mono text-2xs"><span className="text-ok">+{file.additions}</span><span className="text-bad">−{file.deletions}</span></span>
      </div>
      <div className="overflow-x-auto bg-canvas">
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
      </div>
    </div>
  );
}

export function DiffViewer({ patch, downloadHref }: { patch: string; downloadHref: string }) {
  const [copied, setCopied] = useState(false);
  const files = parseDiff(patch);
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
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
      {files.map((file, index) => <FileDiff key={index} file={file} />)}
    </div>
  );
}
