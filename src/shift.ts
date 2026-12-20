import { setTimeout as sleep } from 'node:timers/promises';
import { errorCode } from './queue.ts';
import type { createQueue } from './queue.ts';
import type { Job } from './queue-contract.ts';
import type { ShiftJob, ShiftState, WorkflowControls } from './shift-contract.ts';
import { shiftConfig, shiftStorage } from './shift-state.ts';
import { writeBrief } from './shift-brief.ts';

export type ShiftQueue = Pick<ReturnType<typeof createQueue>, 'discover' | 'status' | 'work'>;
export interface ShiftClock { now(): number; sleep(ms: number): Promise<void> }
const systemClock: ShiftClock = { now: Date.now, sleep };

export function createShift(root: string, queue: ShiftQueue, clock: ShiftClock = systemClock) {
  const storage = shiftStorage(root);
  return {
    start: (config: unknown, onStart?: (id: string) => void) => storage.exclusive(async () => {
      const settings = shiftConfig(config);
      const { repositories } = await queue.status();
      if (settings.repositories.some((name) => !repositories.some((repo) => repo.name === name))) throw new Error('shift_repository_not_registered');
      const state = storage.create(settings, clock.now());
      onStart?.(state.id);
      storage.event(state, clock.now(), 'shift.started');
      return run(state);
    }),
    resume: (id: string, onResume?: (id: string) => void) => storage.exclusive(async () => {
      const state = storage.read(id);
      if (state.endedAt === undefined) {
        const now = clock.now();
        state.downtimeMs += Math.max(0, Math.min(now, state.deadline) - state.lastSeen);
        state.lastSeen = now;
        state.phase = 'idle';
        storage.save(state);
        storage.event(state, now, 'shift.recovered');
        onResume?.(id);
        return run(state);
      }
      return writeBrief(root, storage, state);
    }),
    stop: storage.stop,
    inspect: storage.read,
  };

  function account(state: ShiftState) {
    const now = Math.max(state.lastSeen, clock.now());
    const time = now - state.lastSeen;
    if (state.phase === 'executing') state.executionMs += time;
    else state.idleMs += time;
    state.lastSeen = now;
    storage.save(state);
  }

  async function run(state: ShiftState) {
    const heartbeat = clock === systemClock ? setInterval(() => account(state), 1000) : undefined;
    try {
      const reason = await loop(state);
      account(state);
      state.endedAt = clock.now();
      state.reason = reason;
      storage.save(state);
      storage.event(state, clock.now(), 'shift.finished', undefined, { reason });
      return writeBrief(root, storage, state);
    } finally { clearInterval(heartbeat); }
  }

  async function loop(state: ShiftState) {
    const { config } = state;
    for (;;) {
      if (storage.stopped(state.id)) return 'stop_requested';
      if (clock.now() >= state.deadline) return 'duration_elapsed';
      if (clock.now() >= state.nextDiscovery) {
        account(state);
        state.phase = 'executing';
        storage.save(state);
        const results = await queue.discover().catch((error) => {
          if (errorCode(error) !== 'queue_busy') throw error;
          storage.event(state, clock.now(), 'discovery.deferred', undefined, { outcome: 'queue_busy' });
          return [];
        });
        const successful = new Set(results.filter((result) => !result.error).map((result) => result.repository));
        for (const result of results) storage.event(state, clock.now(), 'repository.discovered', undefined, {
          repository: result.repository, open: result.open ?? null, error: result.error ?? null,
        });
        const { jobs } = await queue.status();
        const seen = new Map(state.discovered.map((job) => [job.id, job]));
        for (const job of jobs) {
          if (!job.current || !successful.has(job.repository)) continue;
          if (!seen.has(job.id)) storage.event(state, clock.now(), 'pr.discovered', job);
          seen.set(job.id, job);
        }
        const latest = new Map(jobs.map((job) => [job.id, job]));
        state.discovered = [...seen.values()].map((job) => latest.get(job.id) ?? job);
        for (const entry of state.jobs) {
          const current = latest.get(entry.job.id);
          if (current) entry.job = current;
        }
        state.nextDiscovery = clock.now() + config.discoverySeconds * 1000;
        account(state);
        state.phase = 'idle';
        storage.save(state);
      }
      if (storage.stopped(state.id) || clock.now() >= state.deadline) continue;
      const budgetSpent = config.maxModelRequests > 0 && state.reservedRequests >= config.maxModelRequests;
      const { repositories, jobs } = await queue.status();
      const enabled = new Set(repositories.filter((repo) => repo.enabled && config.repositories.includes(repo.name)).map((repo) => repo.id));
      const active = state.jobs.find((entry) => !entry.settled);
      if (active) {
        const current = jobs.find((job) => job.id === active.job.id);
        if (!current?.current || !enabled.has(current.repositoryId)) settle(state, active, current, 'job_no_longer_eligible');
        else if (!['queued', 'running', 'interrupted'].includes(current.status)) settle(state, active, current, current.outcome ?? current.status);
        else if (active.attempts > config.maxRetries) settle(state, active, current, 'shift_retry_limit');
        else if (budgetSpent) return 'model_budget_exhausted';
        else {
          active.job = current;
          await work(state, active);
        }
        continue;
      }
      if (budgetSpent) return 'model_budget_exhausted';
      if (state.jobs.length >= config.maxJobs) return 'job_budget_exhausted';
      const job = jobs.find((item) => item.current && item.status === 'queued' && enabled.has(item.repositoryId) &&
        item.headRepositoryId === item.repositoryId && !state.jobs.some((entry) => entry.job.id === item.id));
      if (job) {
        const entry: ShiftJob = { job, attempts: 0, settled: false };
        state.jobs.push(entry);
        storage.save(state);
        await work(state, entry);
      } else {
        await clock.sleep(Math.min(1000, state.deadline - clock.now(), state.nextDiscovery - clock.now()));
        account(state);
      }
    }
  }

  function settle(state: ShiftState, entry: ShiftJob, job: Job | undefined, outcome: string) {
    if (job) entry.job = job;
    entry.outcome = outcome;
    entry.settled = true;
    storage.save(state);
    storage.event(state, clock.now(), 'job.settled', entry.job, { outcome });
  }

  async function work(state: ShiftState, entry: ShiftJob) {
    account(state);
    state.phase = 'executing';
    entry.attempts++;
    storage.save(state);
    storage.event(state, clock.now(), entry.attempts === 1 ? 'job.started' : 'job.recovered', entry.job, { attempt: entry.attempts });
    const timeout = Math.max(1, Math.min(state.config.jobTimeoutSeconds * 1000, state.deadline - clock.now()));
    const deadline = clock.now() + timeout;
    const controls: WorkflowControls = { shiftId: state.id, signal: AbortSignal.timeout(timeout), maxRetries: state.config.maxRetries,
      event(kind, fields) {
        if (typeof fields.runId === 'string') entry.job = { ...entry.job, runId: fields.runId };
        account(state);
        storage.event(state, clock.now(), kind, entry.job, fields);
      },
      reserve(requests) {
        if (clock.now() >= deadline || controls.signal.aborted) throw new Error('shift_job_timeout');
        if (storage.stopped(state.id)) throw new Error('shift_stop_requested');
        const cap = Math.min(requests, state.config.maxModelRequests - state.reservedRequests);
        if (cap < 1) throw new Error('shift_model_budget_exhausted');
        state.reservedRequests += cap;
        state.unobservedAttempts++;
        storage.save(state);
        storage.event(state, clock.now(), 'model.reserved', entry.job, { cap });
        let settled = false;
        return { cap, observed(steps) {
          if (settled || !Number.isSafeInteger(steps) || steps < 0 || steps > cap) return;
          settled = true;
          state.observedRequests += steps;
          state.reservedRequests -= cap - steps;
          state.unobservedAttempts--;
          storage.save(state);
          storage.event(state, clock.now(), 'model.observed', entry.job, { steps });
        } };
      },
    };
    try {
      const job = await queue.work(entry.job.id, entry.job.headSha, controls);
      entry.job = job;
      if (job.status !== 'interrupted') settle(state, entry, job, job.outcome ?? job.status);
      else storage.event(state, clock.now(), 'job.interrupted', job, { outcome: job.outcome });
    } catch (error) {
      const outcome = errorCode(error);
      if (outcome === 'queue_busy' || outcome.startsWith('github_')) {
        storage.event(state, clock.now(), 'job.interrupted', entry.job, { outcome });
        await clock.sleep(Math.min(1000, Math.max(0, state.deadline - clock.now())));
      } else settle(state, entry, undefined, outcome);
    } finally {
      account(state);
      state.phase = 'idle';
      storage.save(state);
    }
  }
}
