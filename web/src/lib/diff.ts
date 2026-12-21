/** Minimal unified-diff parser for read-only rendering of verified repair patches. */

export type DiffLineType = 'add' | 'del' | 'context' | 'hunk' | 'meta';

export interface DiffLine {
  type: DiffLineType;
  text: string;
  oldNumber: number | null;
  newNumber: number | null;
}

export interface DiffFile {
  oldPath: string;
  newPath: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseDiff(patch: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const raw of patch.replace(/\r\n/g, '\n').split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(raw);
      file = { oldPath: match?.[1] ?? raw.slice(11), newPath: match?.[2] ?? raw.slice(11), additions: 0, deletions: 0, lines: [] };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (!file) {
      if (raw.trim() === '') continue;
      file = { oldPath: '', newPath: '', additions: 0, deletions: 0, lines: [] };
      files.push(file);
    }
    if (!inHunk && raw.startsWith('--- ')) { const path = raw.slice(4).replace(/^a\//, ''); if (path !== '/dev/null') file.oldPath = path; continue; }
    if (!inHunk && raw.startsWith('+++ ')) { const path = raw.slice(4).replace(/^b\//, ''); if (path !== '/dev/null') file.newPath = path; continue; }
    const hunk = HUNK.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      file.lines.push({ type: 'hunk', text: raw, oldNumber: null, newNumber: null });
      continue;
    }
    if (!inHunk) {
      if (raw) file.lines.push({ type: 'meta', text: raw, oldNumber: null, newNumber: null });
      continue;
    }
    if (raw.startsWith('+')) {
      file.additions++;
      file.lines.push({ type: 'add', text: raw.slice(1), oldNumber: null, newNumber: newLine++ });
    } else if (raw.startsWith('-')) {
      file.deletions++;
      file.lines.push({ type: 'del', text: raw.slice(1), oldNumber: oldLine++, newNumber: null });
    } else if (raw.startsWith('\\')) {
      file.lines.push({ type: 'meta', text: raw, oldNumber: null, newNumber: null });
    } else if (raw === '' ) {
      // Trailing newline at the end of the patch.
      continue;
    } else {
      file.lines.push({ type: 'context', text: raw.slice(1), oldNumber: oldLine++, newNumber: newLine++ });
    }
  }
  return files.filter((entry) => entry.lines.length > 0 || entry.newPath);
}
