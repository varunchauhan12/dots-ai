#!/usr/bin/env python3
"""Exports a minimal, public projection of genuine Tywin evidence into runs/<name>/.

    python3 scripts/export-evidence.py <state-root> <runs/name> [--shift SHIFT_ID] [--run RUN_ID ...] [--receipts]

Reads the state root without modifying it. Nothing is generated or rewritten except explicit, listed
redactions; timestamps, outcomes and identifiers are copied as recorded.

Published verbatim (byte-identical, SHA-256 recorded in MANIFEST.json):
  shifts/<id>/events.jsonl, state.json, brief.md     scheduler log, final shift state, Morning Brief
  run-<id>/events.jsonl                              Omega workflow and specialist-attempt events
  run-<id>/repair.diff                               the verified, unapplied patch (public repository code)
Published as projections (fields removed, listed in MANIFEST.json):
  shifts/<id>/brief.redacted.json                    brief.json without raw test failure output
  run-<id>/result.json                               report.json without raw failures and the local checkout path
  receipts/*.json                                    recovery-demo receipts, selected fields only (--receipts)
Never exported: SQLite databases, tool journals, checkpoints, handoff artifacts (raw model output), raw test
diagnostics, policies, logs, tokens or approval files.
"""
import argparse, hashlib, json, os, re, shutil, sys
from pathlib import Path

RUN_ID = re.compile(r'^run-[0-9a-f-]{36}$')
SHIFT_ID = re.compile(r'^shift-[0-9a-f-]{36}$')
FORBIDDEN = [re.compile(p) for p in (
    r'/Users/', r'/home/', r'/private/', r'/var/folders/', r'<workspace>', r'\n\s+at [^\n]+:\d+:\d+',
    r'gh[pousr]_[A-Za-z0-9]{30,}', r'github_pat_', r'sk-[A-Za-z0-9]{20,}', r'discord(app)?\.com/api/webhooks/\d',
    r'-----BEGIN [A-Z ]*PRIVATE KEY', r'operatorSecret', r'X-Tywin-Approval', r'Authorization: Bearer')]
RECEIPT_FIELDS = {
    'selection.json': ['id', 'repository', 'pr', 'baseSha', 'headSha', 'preparedAt'],
    'start-invoked.json': ['jobId', 'headSha', 'timestamp'],
    'boundary.json': ['observedAt', 'jobId', 'runId', 'workflowRunId', 'checkpointId', 'createdAt', 'completed', 'next'],
    'termination.json': ['timestamp', 'checkpoint', 'operatorRequested', 'exitCode', 'signal'],
    'resume-invoked.json': ['jobId', 'headSha', 'timestamp'],
    'resume-exit.json': ['timestamp', 'jobId', 'runId', 'exitCode', 'signal'],
}

def sha(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('state_root'); parser.add_argument('out')
    parser.add_argument('--shift'); parser.add_argument('--run', action='append', default=[])
    parser.add_argument('--receipts', action='store_true', help='include recovery-demo receipts from the state root')
    args = parser.parse_args()
    root = Path(args.state_root).expanduser().resolve(); tywin = root / '.tywin'; out = Path(args.out)
    if out.exists(): sys.exit(f'refusing to overwrite {out}; choose a new name')
    if not tywin.is_dir(): sys.exit(f'no .tywin directory in {root}')
    manifest = {'schemaVersion': 1, 'source': 'Tywin state root (path omitted)', 'verbatim': {}, 'projections': {}, 'excluded': [
        'SQLite databases and tool journals', 'checkpoints', 'handoff-*.json (raw model output)',
        'baseline/validation diagnostics (raw test output)', 'policies, logs, tokens, approval files']}
    staged = Path(str(out) + '.partial'); shutil.rmtree(staged, ignore_errors=True)

    def verbatim(src, rel):
        dst = staged / rel; dst.parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(src, dst)
        manifest['verbatim'][rel] = sha(src)
    def projection(rel, value, removed):
        dst = staged / rel; dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(json.dumps(value, indent=2) + '\n'); manifest['projections'][rel] = {'removed': removed}

    runs = list(args.run)
    if args.shift:
        if not SHIFT_ID.match(args.shift): sys.exit('invalid shift id')
        shift = tywin / 'shifts' / args.shift
        for name in ('events.jsonl', 'state.json', 'brief.md'):
            if (shift / name).exists(): verbatim(shift / name, f'shifts/{args.shift}/{name}')
        if (shift / 'brief.json').exists():
            brief = json.loads((shift / 'brief.json').read_text())
            for group in brief.get('repositories', []):
                for entry in group.get('processed', []):
                    for key in ('baseline', 'validation'):
                        for test in entry.get(key, []): test.pop('failures', None)
                    for finding in entry.get('findings', []): finding.pop('artifact', None)
                    runs.append(entry.get('job', {}).get('runId'))
            projection(f'shifts/{args.shift}/brief.redacted.json', brief,
                       ['processed[].baseline[].failures', 'processed[].validation[].failures', 'processed[].findings[].artifact'])
    for run in dict.fromkeys(r for r in runs if r):
        if not RUN_ID.match(run): sys.exit(f'invalid run id {run}')
        directory = tywin / run
        if not directory.is_dir(): sys.exit(f'run {run} not found')
        for name in ('events.jsonl', 'repair.diff'):
            if (directory / name).exists(): verbatim(directory / name, f'{run}/{name}')
        if (directory / 'report.json').exists():
            report = json.loads((directory / 'report.json').read_text())
            for key in ('baseline', 'validation'):
                for test in report.get(key, []): test.pop('failures', None)
            report.pop('repository', None); report.pop('handoffs', None)
            projection(f'{run}/result.json', report, ['repository (local checkout path)', 'handoffs (artifact names)',
                                                       'baseline[].failures', 'validation[].failures'])
    if args.receipts:
        for name, fields in RECEIPT_FIELDS.items():
            if (root / name).exists():
                record = json.loads((root / name).read_text())
                projection(f'receipts/{name}', {k: record[k] for k in fields if k in record},
                           sorted(set(record) - set(fields)))

    for path in staged.rglob('*'):
        if path.is_file():
            text = path.read_text(errors='replace')
            for pattern in FORBIDDEN:
                if pattern.search(text):
                    shutil.rmtree(staged); sys.exit(f'refusing to export: {path.relative_to(staged)} matches {pattern.pattern}')
    (staged / 'MANIFEST.json').write_text(json.dumps(manifest, indent=2) + '\n')
    os.rename(staged, out)
    print(f'exported {len(manifest["verbatim"])} verbatim and {len(manifest["projections"])} projected files to {out}')

if __name__ == '__main__':
    main()
