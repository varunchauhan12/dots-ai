import { join } from 'node:path';
import { createQueue } from '../src/queue.ts';
import { repairRepository } from '../src/external.ts';
import { createShift } from '../src/shift.ts';
import type { GitHub } from '../src/github.ts';
import type { PullRequest } from '../src/queue-contract.ts';
import { readJson } from '../src/recovery.ts';
import { investigationBoundary } from '../src/recovery-demo-boundary.ts';
import { approval, correct, diagnosis, launch } from './external-child.ts';

const root = process.cwd();
const [mode, id, sha] = process.argv.slice(2);
const pulls = readJson<PullRequest[]>(join(root, 'pulls.json'));
const github: GitHub = { repository: async (name) => ({ id: 1, name }), openPulls: async () => pulls };
const queue = createQueue(root, github, (directory, options) => repairRepository(directory, { ...options,
  async onEvent(event) {
    const boundary = mode === 'investigator-crash' ? investigationBoundary(directory, options.runId!, event) : undefined;
    if (boundary || (mode !== 'investigator-crash' && mode.endsWith('crash') &&
        event.kind === 'workflow.checkpointed' && event.checkpoint?.nextNodeIds.includes('enforce'))) {
      process.send?.({ runId: options.runId, shiftId: options.controls?.shiftId, boundary });
      await new Promise<void>(() => setInterval(() => {}, 1000));
    }
  },
}, { launch, specialist: async ({ role, onModelSteps }) => {
  onModelSteps?.(1);
  if (role === 'reviewer') return approval;
  if (mode.endsWith('resume') && !(mode === 'investigator-resume' && role === 'repair_engineer')) throw new Error('duplicate_handoff');
  return role === 'investigator' ? diagnosis : { edits: [correct] };
} }));
try {
  let now = Date.now();
  const resumeClock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  const shift = createShift(root, queue, mode === 'shift-resume' ? resumeClock : undefined);
  const result = mode === 'shift-crash' ? await shift.start({ repositories: ['example/one'], durationSeconds: 30,
    authorizedPullRequests: pulls.map(({ number, baseSha, headSha }) => ({ repository: 'example/one', number, baseSha, headSha })),
    discoverySeconds: 10, jobTimeoutSeconds: 15, maxJobs: 1, maxRetries: 1, maxModelRequests: 3 }) :
    mode === 'shift-resume' ? await shift.resume(id) : await queue.work(Number(id), sha);
  console.log(JSON.stringify(result));
} finally { queue.close(); }
