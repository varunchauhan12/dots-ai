import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core';

export function atomicJson(path: string, value: object) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export type Terminal = { status: 'succeeded' | 'failed'; outcome: string };
export type SavedCheckpoint = {
  runId: string;
  workflowRunId: string;
  checkpoint: AgentWorkflowCheckpoint;
  terminal?: Terminal;
};

type RunIdentity = { version: 2; runId: string; originalWorkflowRunId: string | null };

export function validRunId(id: string) {
  return /^run-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
}

export function openRun(root: string, requestedId?: string, initialize = false) {
  const state = join(root, '.tywin');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  if (!lstatSync(state).isDirectory()) throw new Error('state_not_a_directory');
  const runId = requestedId ?? `run-${randomUUID()}`;
  if (!validRunId(runId)) throw new Error('invalid_run_id');
  // SQLite releases this workspace-wide writer lock on SIGKILL. Keep it separate from the tool journal.
  const lock = new DatabaseSync(join(state, 'maintenance-lock.sqlite'));
  try {
    try { lock.exec('BEGIN IMMEDIATE'); } catch (error) {
      if (error instanceof Error && /database is locked/.test(error.message)) throw new Error('maintenance_in_progress');
      throw error;
    }
    const runDir = join(state, runId);
    const manifest = join(runDir, 'run.json');
    if (!requestedId || (initialize && !existsSync(manifest))) {
      mkdirSync(runDir, { mode: 0o700, recursive: initialize });
      if (!lstatSync(runDir).isDirectory()) throw new Error('invalid_run_directory');
      atomicJson(manifest, { version: 2, runId, originalWorkflowRunId: null } satisfies RunIdentity);
    }
    if (!existsSync(manifest) || !lstatSync(runDir).isDirectory()) throw new Error('unknown_run_id');
    const identity = readJson<RunIdentity>(manifest);
    if (identity.version !== 2 || identity.runId !== runId) throw new Error('invalid_run_identity');
    const checkpointFile = join(runDir, 'checkpoint.json');
    const saved = existsSync(checkpointFile) ? readJson<SavedCheckpoint>(checkpointFile) : undefined;
    if (saved && (saved.runId !== runId || !identity.originalWorkflowRunId)) throw new Error('invalid_checkpoint_identity');
    return {
      runDir, runId, saved, identity,
      close: () => lock.close(),
      identify(workflowRunId: string) {
        if (identity.originalWorkflowRunId === null) {
          identity.originalWorkflowRunId = workflowRunId;
          atomicJson(manifest, identity);
        }
      },
      log(kind: string, fields: Record<string, string | number | null> = {}) {
        appendFileSync(join(runDir, 'events.jsonl'), `${JSON.stringify({ timestamp: new Date().toISOString(), kind, runId, ...fields })}\n`, { mode: 0o600 });
      },
      checkpoint(record: SavedCheckpoint) {
        atomicJson(checkpointFile, record);
        appendFileSync(join(runDir, 'checkpoints.jsonl'), `${JSON.stringify(record)}\n`, { mode: 0o600 });
      },
    };
  } catch (error) {
    lock.close();
    throw error;
  }
}
