import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { repairRepository } from '../src/external.ts';
import type { Launch } from '../src/external-tests.ts';
import type { Edit } from '../src/external-policy.ts';
import type { Specialist } from '../src/external-worker.ts';

const project = join(import.meta.dirname, '..');
export const correct = { path: 'src/value.ts', before: 'width = 2', after: 'width = 3' };
export const diagnosis = { rootCause: 'The exported width is wrong.', evidence: ['width is three units'], repairGuidance: 'Correct the exported width.' };
export const approval = { verdict: 'approve', findings: ['The change addresses the failing assertion.'] };

export function fixtureSpecialist(worker: (input: { root: string; context: string }) => Promise<Edit[]>): Specialist {
  return async (input) => input.role === 'investigator' ? diagnosis : input.role === 'reviewer' ? approval : { edits: await worker(input) };
}

// A test double for Seatbelt, not for Vitest: the fixture executes an actual test subprocess.
export const launch: Launch = async ({ cwd, args }) => {
  if (args.slice(0, 3).join(' ') !== 'run test --') throw new Error('unexpected_fixture_command');
  const result = spawnSync(process.execPath, [join(project, 'node_modules/vitest/vitest.mjs'), 'run', ...args.slice(3)], { cwd, encoding: 'utf8', timeout: 10_000 });
  if (result.error) throw result.error;
  return { exitCode: result.status, output: `${result.stdout}\n${result.stderr}` };
};

if (process.argv[1] === import.meta.filename) {
  const [mode, id] = process.argv.slice(2);
  let runId = '';
  async function pause(original?: string) {
    process.send?.({ runId, original });
    await new Promise<void>(() => setInterval(() => {}, 1_000));
  }
  const result = await repairRepository(process.cwd(), {
    ...(mode.startsWith('resume') ? { runId: id } : { policyFile: id }),
    onStart: (newId) => { runId = newId; },
    async onEvent(event) {
      if (mode === 'start' && event.kind === 'workflow.checkpointed' && event.checkpoint?.nextNodeIds.includes('enforce')) {
        await pause(event.workflowRunId);
      }
    },
  }, { launch, specialist: async ({ role }) => {
    if (role === 'reviewer') {
      if (mode === 'review-in-flight') await pause();
      if (mode === 'resume-in-flight') throw new Error('duplicate_review');
      return approval;
    }
    if (mode.startsWith('resume')) throw new Error('duplicate_handoff');
    return role === 'investigator' ? diagnosis : { edits: [correct] };
  } });
  console.log(JSON.stringify(result));
  if (result.status !== 'succeeded') process.exitCode = 1;
}
