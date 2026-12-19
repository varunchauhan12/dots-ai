import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { compareCodeUnits } from './compare.ts';
import { editablePath } from './external-policy.ts';
import type { Edit, Policy } from './external-policy.ts';
import type { TestResult } from './external-tests.ts';
import type { Tracked } from './external-git.ts';

export function verifyTracked(workspace: string, files: Tracked[]) {
  const fingerprint = () => {
    const hash = createHash('sha256');
    for (const { path } of files) {
      const full = join(workspace, path);
      const stat = lstatSync(full);
      if (!stat.isFile() || stat.nlink !== 1 || realpathSync(full) !== full) throw new Error('tracked_files_changed');
      hash.update(JSON.stringify([path, stat.mode, createHash('sha256').update(readFileSync(full)).digest('hex')]));
    }
    return hash.digest('hex');
  };
  const expected = fingerprint();
  return () => {
    try { if (fingerprint() === expected) return; } catch { /* Files may have been removed. */ }
    throw new Error('tracked_files_changed');
  };
}

export function applyEdits(policy: Policy, workspace: string, files: Tracked[], edits: Edit[]) {
  const sources = new Map<string, { before: string; after: string }>();
  for (const edit of edits) {
    if (!editablePath(policy, edit.path) || !files.some(({ path }) => path === edit.path)) throw new Error('proposal_out_of_scope');
    const source = sources.get(edit.path) ?? (() => {
      const before = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(join(workspace, edit.path)));
      return { before, after: before };
    })();
    const index = source.after.indexOf(edit.before);
    if (index < 0 || source.after.indexOf(edit.before, index + 1) !== -1) throw new Error('proposal_context_mismatch');
    source.after = source.after.slice(0, index) + edit.after + source.after.slice(index + edit.before.length);
    sources.set(edit.path, source);
  }
  const changed: string[] = [];
  for (const [path, source] of sources) {
    if (source.before === source.after) continue;
    writeFileSync(join(workspace, path), source.after);
    changed.push(path);
  }
  if (!changed.length) throw new Error('proposal_no_changes');
  return changed.sort(compareCodeUnits);
}

export function repairContext(policy: Policy, workspace: string, files: Tracked[], tests: TestResult[]) {
  const failure = tests.flatMap((test) => test.failures).join('\n').slice(0, 12_000);
  const lower = failure.toLowerCase();
  const textFiles = files.map(({ path }) => path);
  const editable = textFiles.filter((path) => editablePath(policy, path));
  const relevant = textFiles.filter((path) => !editable.includes(path) && lower.includes(path.toLowerCase()) && /\.[cm]?[jt]sx?$/.test(path));
  const rank = (path: string) => {
    const name = basename(path).replace(/\.[^.]+$/, '').toLowerCase();
    return (lower.includes(path.toLowerCase()) ? 100 : 0) + (lower.includes(name) ? 10 : 0);
  };
  const snippets: { path: string; text: string }[] = [];
  let budget = 36_000;
  for (const path of [...relevant.slice(0, 4), ...editable.sort((a, b) => rank(b) - rank(a))]) {
    const text = readFileSync(join(workspace, path), 'utf8').slice(0, Math.min(budget, 6_000));
    snippets.push({ path, text });
    budget -= text.length;
    if (budget <= 0) break;
  }
  return JSON.stringify({ failures: failure, editableFiles: editable, files: snippets });
}
