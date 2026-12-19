import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { runMaintenance } from '../src/workflow.ts';

const boundary = process.argv[2];
const root = process.cwd();
let runId: string;

async function stopAtBoundary() {
  process.send?.({ runId });
  // Keep the child stopped until the parent actually sends SIGKILL.
  await new Promise<void>(() => setInterval(() => {}, 1_000));
}

const result = await runMaintenance(root, async () => {
  appendFileSync(join(root, 'worker.calls'), 'proposal worker called\n');
  if (boundary === 'in-flight') await stopAtBoundary();
  if (boundary === 'worker-failed') return { status: 'auth_unavailable', exitCode: 1 };
  return { status: 'proposed', usersPath: '/api/v1/users' };
}, {
  onStart: (id) => { runId = id; },
  async onEvent(event) {
    if ((boundary === 'checkpoint' && event.kind === 'workflow.checkpointed' &&
      event.checkpoint?.nextNodeIds.includes('validate')) ||
      (boundary === 'journal' && event.kind === 'workflow.step.finished' && event.nodeId === 'repair')) {
      await stopAtBoundary();
    }
  },
  afterPromotion: boundary === 'rename' ? stopAtBoundary : undefined,
});
console.log(JSON.stringify(result));
if (result.status !== 'succeeded') process.exitCode = 1;
