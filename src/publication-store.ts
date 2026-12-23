import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PublicationApproval, PublicationCheck, PublicationOperation, PublicationProblem } from './publication-contract.ts';
import type { Job } from './queue-contract.ts';

export function openPublicationStore(root: string) {
  const tywin = join(root, '.tywin');
  mkdirSync(tywin, { recursive: true, mode: 0o700 });
  if (!lstatSync(tywin).isDirectory()) throw new Error('invalid_publication_directory');
  const directory = join(tywin, 'publication');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error('invalid_publication_directory');
  chmodSync(directory, 0o700);
  const path = join(directory, 'operations.sqlite');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('invalid_publication_directory');
  const db = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY, repository_id INTEGER NOT NULL, pr INTEGER NOT NULL, job_id INTEGER NOT NULL,
        action TEXT NOT NULL, approved_head TEXT NOT NULL, payload TEXT NOT NULL,
        UNIQUE(job_id, action), UNIQUE(repository_id, pr, action, approved_head)
      );
      CREATE TABLE IF NOT EXISTS audit (
        seq INTEGER PRIMARY KEY, operation_id TEXT NOT NULL, timestamp TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reconciled (
        id TEXT PRIMARY KEY, job_id INTEGER NOT NULL, action TEXT NOT NULL, reconciled_at TEXT NOT NULL, payload TEXT NOT NULL
      );`);
  } catch (error) { db.close(); throw error; }
  const transaction = <T>(run: () => T) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = run(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const audit = db.prepare('INSERT INTO audit(operation_id,timestamp,kind,payload) VALUES(?,?,?,?)');
  return {
    close: () => db.close(),
    get(jobId: number, action: PublicationApproval['action']): PublicationOperation | null {
      const row = db.prepare('SELECT payload FROM operations WHERE job_id=? AND action=?').get(jobId, action);
      return row ? JSON.parse(String(row.payload)) as PublicationOperation : null;
    },
    begin(job: Job, approval: PublicationApproval, checks: PublicationCheck[]): PublicationOperation {
      return transaction(() => {
        // Never resend after an ambiguous outcome, including one on a different revision of this PR.
        const previous = db.prepare(`SELECT 1 FROM operations WHERE repository_id=? AND pr=?
          AND json_extract(payload, '$.state') IN ('submitted', 'uncertain') LIMIT 1`).get(job.repositoryId, job.number);
        if (previous) throw new Error('already_attempted');
        const operation: PublicationOperation = { id: randomUUID(), action: approval.action, state: 'submitted',
          requestedAt: new Date().toISOString(), finishedAt: null, approval, commitSha: null, checks, problem: null };
        const payload = JSON.stringify(operation);
        if (!db.prepare('INSERT OR IGNORE INTO operations VALUES(?,?,?,?,?,?,?)').run(
          operation.id, job.repositoryId, job.number, job.id, operation.action, approval.headSha, payload).changes) throw new Error('already_attempted');
        audit.run(operation.id, operation.requestedAt, `${approval.action}.approved_for_submission`, JSON.stringify({
          repository: job.repository, repositoryId: job.repositoryId, prNumber: job.number, jobId: job.id, runId: job.runId, approval, checks,
        }));
        return operation;
      });
    },
    /**
     * Operator reconciliation of a submitted or uncertain operation that GitHub proves was not applied. The operation and
     * its audit trail are kept; it moves to `reconciled`, so one new, separately approved attempt becomes possible.
     */
    reconcileNotApplied(operationId: string, evidence: Record<string, unknown>) {
      return transaction(() => {
        const row = db.prepare('SELECT job_id, action, payload FROM operations WHERE id=?').get(operationId);
        const operation = row ? JSON.parse(String(row.payload)) as PublicationOperation : null;
        if (!row || !operation || !['submitted', 'uncertain'].includes(operation.state)) throw new Error('nothing_to_reconcile');
        const at = new Date().toISOString();
        db.prepare('INSERT INTO reconciled VALUES(?,?,?,?,?)').run(operationId, Number(row.job_id), String(row.action), at, String(row.payload));
        db.prepare('DELETE FROM operations WHERE id=?').run(operationId);
        audit.run(operationId, at, `${operation.action}.reconciled_not_applied`, JSON.stringify(evidence));
        return operation;
      });
    },
    finish(operation: PublicationOperation, state: Exclude<PublicationOperation['state'], 'submitted'>, commitSha: string | null, problem: PublicationProblem | null) {
      return transaction(() => {
        const finished = { ...operation, state, commitSha, problem, finishedAt: new Date().toISOString() };
        const payload = JSON.stringify(finished);
        db.prepare('UPDATE operations SET payload=? WHERE id=?').run(payload, operation.id);
        audit.run(operation.id, finished.finishedAt, `${operation.action}.${state}`, payload);
        return finished;
      });
    },
  };
}
