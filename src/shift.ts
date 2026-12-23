import { setTimeout as sleep } from 'node:timers/promises';
import { errorCode } from './queue.ts';
import type { createQueue } from './queue.ts';
import type { Job } from './queue-contract.ts';
import type { ShiftJob, ShiftState, WorkflowControls } from './shift-contract.ts';
import { revisionRejection, shiftConfig, shiftStorage } from './shift-state.ts';
import { writeBrief } from './shift-brief.ts';
import { configuredNotifiers, createNotifications } from './notify.ts';
import type { BriefNotifier } from './notify-contract.ts';
import { writeReports } from './reports.ts';

export type ShiftQueue = Pick<ReturnType<typeof createQueue>, 'discover' | 'status' | 'work'>;
export interface ShiftClock { now(): number; sleep(ms: number): Promise<void> }
const systemClock: ShiftClock = { now: Date.now, sleep };

export type ShiftReports = (root: string, shiftId: string) => Promise<unknown>;

export function createShift(root: string, queue: ShiftQueue, clock: ShiftClock = systemClock, notifiers: readonly BriefNotifier[] = configuredNotifiers(),
    reports: ShiftReports = writeReports) {
  const storage = shiftStorage(root);
  const notifications = createNotifications({ path: storage.path, notifiers, clock });
  /**
   * Runs after the brief is persisted. Delivery outcomes are recorded, never thrown. The PDF reports are
   * rendered last from the persisted brief: a report failure is recorded in reports.json and cannot change
   * the brief, the delivery or the shift outcome.
   */
  const publish = async (state: ShiftState) => {
    const brief = writeBrief(root, storage, state);
    await notifications.deliver(state);
    try { await reports(root, state.id); } catch { /* Recorded by the reporter; retried from the API or CLI. */ }
    return brief;
  };
  return {
    start: (config: unknown, onStart?: (id: string) => void) => storage.exclusive(async () => {
      const settings = shiftConfig(config);
      const { repositories } = await queue.status();
      if (settings.repositories.some((name) => !repositories.some((repo) => repo.name === name))) throw new Error('shift_repository_not_registered');
      const state = storage.create(settings, clock.now());
      notifications.enroll(state.id);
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
        state.nextDiscovery = now; // Refresh on restart; no work is authorized by an old poll.
        state.phase = 'idle';
        storage.save(state);
        storage.event(state, now, 'shift.recovered');
        onResume?.(id);
        return run(state);
      }
      return publish(state);
    }),
    stop: storage.stop,
    inspect: storage.read,
    notifications: notifications.read,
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
    } finally { clearInterval(heartbeat); }
    return publish(state);
  }

  async function loop(state: ShiftState) {
    const { config } = state;
    let refreshed = new Set<string>();
    for (;;) {
      if (storage.stopped(state.id)) return 'stop_requested';
      if (clock.now() >= state.deadline) return 'duration_elapsed';
      if (clock.now() >= state.nextDiscovery) refreshed = await monitor(state);
      if (storage.stopped(state.id) || clock.now() >= state.deadline) continue;

      // Zero is test-only mode: run baselines but reserve() never permits a model call.
      const budgetSpent = config.maxModelRequests > 0 && state.reservedRequests >= config.maxModelRequests;
      const active = state.jobs.find((entry) => !entry.settled);
      if (active || (!budgetSpent && state.jobs.length < config.maxJobs && refreshed.size > 0)) {
        const { repositories, jobs } = await queue.status();
        if (storage.stopped(state.id) || clock.now() >= state.deadline) continue;
        const enabled = new Set(repositories.filter((repo) => repo.enabled && config.repositories.includes(repo.name)).map((repo) => repo.id));
        if (active) {
          const current = jobs.find((job) => job.id === active.job.id);
          const rejection = current && revisionRejection(config, current);
          if (!current?.current || !enabled.has(current.repositoryId)) settle(state, active, current, 'job_no_longer_eligible');
          else if (rejection) settle(state, active, current, rejection);
          else if (!['queued', 'running', 'interrupted'].includes(current.status)) settle(state, active, current, current.outcome ?? current.status);
          else if (budgetSpent) settle(state, active, current, 'shift_model_budget_exhausted');
          else if (active.attempts > config.maxRetries) settle(state, active, current, 'shift_retry_limit');
          else if (refreshed.has(current.repository)) {
            active.job = current;
            await work(state, active);
            continue;
          }
          if (active.settled) continue;
        } else {
          const job = jobs.find((item) => item.current && item.status === 'queued' && enabled.has(item.repositoryId) &&
            refreshed.has(item.repository) && !revisionRejection(config, item) && !state.jobs.some((entry) => entry.job.id === item.id));
          if (job) {
            const entry: ShiftJob = { job, attempts: 0, settled: false };
            state.jobs.push(entry);
            storage.save(state);
            await work(state, entry);
            continue;
          }
        }
      }
      const wait = Math.min(1000, state.deadline - clock.now(), state.nextDiscovery - clock.now());
      if (wait > 0) await clock.sleep(wait);
      account(state);
    }
  }

  async function monitor(state: ShiftState) {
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
    if (successful.size) {
      const { jobs } = await queue.status();
      const seen = new Map(state.discovered.map((job) => [job.id, job]));
      const latest = new Map<number, Job>();
      for (const job of jobs) {
        if (!successful.has(job.repository)) continue;
        latest.set(job.id, job);
        const previous = seen.get(job.id);
        if (!previous && !job.current) continue;
        const revision = { baseSha: job.baseSha, headSha: job.headSha, headRepositoryId: job.headRepositoryId };
        if (!previous) storage.event(state, clock.now(), 'pr.discovered', job, revision);
        else if (previous.current !== job.current || previous.headRepositoryId !== job.headRepositoryId) {
          storage.event(state, clock.now(), 'pr.changed', job, { ...revision, current: Number(job.current) });
        }
        const rejection = job.current && revisionRejection(state.config, job);
        if (rejection && (!previous?.current || revisionRejection(state.config, previous) !== rejection)) {
          storage.event(state, clock.now(), 'pr.revision_rejected', job, { ...revision, outcome: rejection });
        }
        seen.set(job.id, job);
      }
      state.discovered = [...seen.values()];
      for (const entry of state.jobs) entry.job = latest.get(entry.job.id) ?? entry.job;
    }
    state.nextDiscovery = clock.now() + state.config.discoverySeconds * 1000;
    account(state);
    state.phase = 'idle';
    storage.save(state);
    return successful;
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
