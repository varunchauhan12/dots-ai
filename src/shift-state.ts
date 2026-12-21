import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { commitSha, repositoryName } from './github.ts';
import { atomicJson, readJson } from './recovery.ts';
import type { Job } from './queue-contract.ts';
import type { AuthorizedPullRequest, EventFields, ShiftConfig, ShiftEvent, ShiftState } from './shift-contract.ts';

export function shiftConfig(value: unknown): ShiftConfig {
  if (!value || typeof value !== 'object') throw new Error('invalid_shift_config');
  const config = value as ShiftConfig;
  if (!Array.isArray(config.repositories) || config.repositories.length === 0 || config.repositories.length > 100 ||
      !config.repositories.every((name) => typeof name === 'string')) throw new Error('invalid_shift_repositories');
  const limits = { durationSeconds: [1, 86_400], discoverySeconds: [1, 3_600], jobTimeoutSeconds: [1, 3_600],
    maxJobs: [1, 100], maxRetries: [0, 3], maxModelRequests: [0, 1_000] } as const;
  const numbers = Object.entries(limits).map(([key, [min, max]]) => {
    const count = config[key as keyof typeof limits];
    if (!Number.isSafeInteger(count) || count < min || count > max) throw new Error('invalid_shift_limits');
    return [key, count];
  });
  const repositories = [...new Set(config.repositories.map(repositoryName))];
  if (Object.keys(config).some((key) => !Object.hasOwn(limits, key) && key !== 'repositories' && key !== 'authorizedPullRequests')) {
    throw new Error('invalid_shift_config');
  }
  const result = { ...Object.fromEntries(numbers), repositories } as ShiftConfig;
  if (Object.hasOwn(config, 'authorizedPullRequests')) {
    result.authorizedPullRequests = authorizedPullRequests(config.authorizedPullRequests, repositories);
  }
  return result;
}

function authorizedPullRequests(value: unknown, repositories: string[]): AuthorizedPullRequest[] {
  const invalid = () => new Error('invalid_shift_authorized_pull_requests');
  if (!Array.isArray(value) || value.length > 1_000) throw invalid();
  const seen = new Set<string>();
  return value.map((entry: Partial<AuthorizedPullRequest> | null) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 4) throw invalid();
    const { repository: name, number, baseSha, headSha } = entry;
    if (typeof name !== 'string' || typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 ||
        typeof baseSha !== 'string' || !commitSha.test(baseSha) || typeof headSha !== 'string' || !commitSha.test(headSha)) throw invalid();
    const repository = repositoryName(name);
    const key = `${repository}#${number}`;
    if (!repositories.includes(repository) || seen.has(key)) throw invalid();
    seen.add(key);
    return { repository, number, baseSha, headSha };
  });
}

export function revisionRejection(config: ShiftConfig, job: Job) {
  if (job.headRepositoryId !== job.repositoryId) return 'untrusted_pr_head';
  if (config.authorizedPullRequests === undefined) return;
  const entry = config.authorizedPullRequests.find(({ repository, number }) => repository === job.repository && number === job.number);
  if (!entry) return 'pr_not_authorized';
  if (entry.baseSha !== job.baseSha || entry.headSha !== job.headSha) return 'pr_revision_changed';
}

export function shiftStorage(root: string) {
  const base = join(root, '.tywin');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!lstatSync(base).isDirectory()) throw new Error('invalid_shift_directory');
  const shifts = join(base, 'shifts');
  mkdirSync(shifts, { recursive: true, mode: 0o700 });
  if (!lstatSync(shifts).isDirectory()) throw new Error('invalid_shift_directory');
  const path = (id: string) => {
    if (!/^shift-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error('invalid_shift_id');
    return join(shifts, id);
  };
  const read = (id: string) => readJson<ShiftState>(join(path(id), 'state.json'));
  const save = (state: ShiftState) => atomicJson(join(path(state.id), 'state.json'), state);
  return {
    path, read, save,
    create(config: ShiftConfig, now: number) {
      const state: ShiftState = { id: `shift-${randomUUID()}`, config, startedAt: now, deadline: now + config.durationSeconds * 1000,
        nextDiscovery: now, lastSeen: now, phase: 'idle', executionMs: 0, idleMs: 0, downtimeMs: 0,
        reservedRequests: 0, observedRequests: 0, unobservedAttempts: 0, jobs: [], discovered: [] };
      mkdirSync(path(state.id), { mode: 0o700 });
      save(state);
      return state;
    },
    async exclusive<T>(action: () => Promise<T>) {
      const lock = new DatabaseSync(join(shifts, 'scheduler-lock.sqlite'));
      try {
        try { lock.exec('BEGIN IMMEDIATE'); }
        catch (error) {
          if (error instanceof Error && /database is locked/.test(error.message)) throw new Error('shift_scheduler_busy');
          throw error;
        }
        return await action();
      } finally { lock.close(); }
    },
    stop(id: string) {
      read(id);
      try { writeFileSync(join(path(id), 'stop'), '', { flag: 'wx', mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    },
    stopped(id: string) { return existsSync(join(path(id), 'stop')); },
    event(state: ShiftState, now: number, kind: string, job?: Job, data: EventFields = {}) {
      const event: ShiftEvent = { schemaVersion: 1, id: randomUUID(), timestamp: new Date(now).toISOString(), shiftId: state.id, kind,
        repository: job?.repository ?? (typeof data.repository === 'string' ? data.repository : null),
        repositoryId: job?.repositoryId ?? null, jobId: job?.id ?? null, prNumber: job?.number ?? null,
        runId: typeof data.runId === 'string' ? data.runId : job?.runId ?? null, data };
      appendFileSync(join(path(state.id), 'events.jsonl'), `${JSON.stringify(event)}\n`, { mode: 0o600 });
    },
  };
}

export type ShiftStorage = ReturnType<typeof shiftStorage>;
