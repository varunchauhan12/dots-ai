import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Job, JobStatus, PullRequest, Repository } from './queue-contract.ts';

const jobQuery = `SELECT j.id,j.repository_id repositoryId,r.name repository,j.pr_number number,j.title,
  j.base_sha baseSha,j.head_sha headSha,j.head_repo_id headRepositoryId,j.status,j.current,
  j.run_id runId,j.outcome,j.updated_at updatedAt FROM jobs j JOIN repositories r ON r.id=j.repository_id`;
type JobRow = Omit<Job, 'current'> & { current: number };
const asJob = (row: JobRow): Job => ({ ...row, current: row.current === 1 });
type RepositoryRow = { id: number; name: string; enabled: number; policy: string };
const asRepository = (row: RepositoryRow): Repository => ({ ...row, enabled: row.enabled === 1, policy: JSON.parse(row.policy) });

export function openQueue(root: string) {
  const directory = join(root, '.tywin');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error('invalid_queue_directory');
  const db = new DatabaseSync(join(directory, 'queue.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS repositories (
        id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL, policy TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY, repository_id INTEGER NOT NULL REFERENCES repositories(id),
        pr_number INTEGER NOT NULL, title TEXT NOT NULL, base_sha TEXT NOT NULL, head_sha TEXT NOT NULL,
        head_repo_id INTEGER, status TEXT NOT NULL, current INTEGER NOT NULL,
        run_id TEXT UNIQUE, outcome TEXT, updated_at TEXT NOT NULL,
        UNIQUE(repository_id,pr_number,base_sha,head_sha)
      );
      CREATE TABLE IF NOT EXISTS shift_claims (
        job_id INTEGER PRIMARY KEY REFERENCES jobs(id), shift_id TEXT NOT NULL
      );`);
  } catch (error) { db.close(); throw error; }
  return {
    close: () => db.close(),
    // Separate connection/file so job claims and run IDs are committed before Omega starts.
    async exclusive<T>(run: () => Promise<T>) {
      const lock = new DatabaseSync(join(directory, 'queue-worker-lock.sqlite'));
      try {
        try { lock.exec('BEGIN IMMEDIATE'); } catch (error) {
          if (error instanceof Error && /database is locked/.test(error.message)) throw new Error('queue_busy');
          throw error;
        }
        return await run();
      } finally { lock.close(); }
    },
    register(repository: Repository) {
      db.prepare('INSERT INTO repositories(id,name,enabled,policy) VALUES(?,?,?,?)').run(
        repository.id, repository.name, Number(repository.enabled), JSON.stringify(repository.policy));
    },
    repositories() {
      return (db.prepare('SELECT * FROM repositories ORDER BY name').all() as RepositoryRow[]).map(asRepository);
    },
    repository(name: string) {
      const row = db.prepare('SELECT * FROM repositories WHERE name=?').get(name) as RepositoryRow | undefined;
      if (!row) throw new Error('repository_not_registered');
      return asRepository(row);
    },
    setPolicy(id: number, policy: Repository['policy']) {
      db.prepare('UPDATE repositories SET policy=? WHERE id=?').run(JSON.stringify(policy), id);
    },
    setEnabled(name: string, enabled: boolean) {
      if (!db.prepare('UPDATE repositories SET enabled=? WHERE name=?').run(Number(enabled), name).changes) throw new Error('repository_not_registered');
    },
    jobs() { return (db.prepare(`${jobQuery} ORDER BY j.id`).all() as JobRow[]).map(asJob); },
    job(id: number) {
      const row = db.prepare(`${jobQuery} WHERE j.id=?`).get(id) as JobRow | undefined;
      if (!row) throw new Error('job_not_found');
      return asJob(row);
    },
    shiftOwner(id: number) {
      return db.prepare('SELECT shift_id AS id FROM shift_claims WHERE job_id=?').get(id)?.id;
    },
    claimForShift(id: number, shiftId: string) {
      db.prepare('INSERT OR IGNORE INTO shift_claims(job_id,shift_id) VALUES(?,?)').run(id, shiftId);
    },
    interruptAbandoned() {
      db.prepare("UPDATE jobs SET status='interrupted',outcome='worker_interrupted',updated_at=? WHERE status='running'").run(new Date().toISOString());
    },
    status(id: number, status: JobStatus, outcome: string | null, runId: string | null) {
      db.prepare('UPDATE jobs SET status=?,outcome=?,run_id=?,updated_at=? WHERE id=?')
        .run(status, outcome, runId, new Date().toISOString(), id);
    },
    sync(repository: Repository, pulls: PullRequest[]) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const now = new Date().toISOString();
        const key = (pr: Pick<PullRequest, 'number' | 'baseSha' | 'headSha'>) => `${pr.number}:${pr.baseSha}:${pr.headSha}`;
        const active = new Set(pulls.map(key));
        const previous = db.prepare(`${jobQuery} WHERE j.repository_id=? AND j.current=1`).all(repository.id) as JobRow[];
        const stale = db.prepare('UPDATE jobs SET current=0,updated_at=? WHERE id=?');
        for (const job of previous) if (!active.has(key(job))) stale.run(now, job.id);
        const upsert = db.prepare(`INSERT INTO jobs(repository_id,pr_number,title,base_sha,head_sha,head_repo_id,status,current,outcome,updated_at)
          VALUES(?,?,?,?,?,?,?,1,?,?) ON CONFLICT(repository_id,pr_number,base_sha,head_sha)
          DO UPDATE SET current=1,title=excluded.title,head_repo_id=excluded.head_repo_id,updated_at=excluded.updated_at
          WHERE jobs.current=0 OR jobs.title<>excluded.title OR jobs.head_repo_id IS NOT excluded.head_repo_id`);
        for (const pr of pulls) {
          if (pr.repositoryId !== repository.id) throw new Error('github_repository_identity_mismatch');
          const same = pr.headRepositoryId === repository.id;
          upsert.run(repository.id, pr.number, pr.title, pr.baseSha, pr.headSha, pr.headRepositoryId,
            same ? 'queued' : 'needs_human_review', same ? null : 'untrusted_pr_head', now);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}

export type QueueStore = ReturnType<typeof openQueue>;
