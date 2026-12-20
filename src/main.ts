import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { repairRepository } from './external.ts';
import { validRunId } from './recovery.ts';
import { runMaintenance } from './workflow.ts';

const args = process.argv.slice(2);
if (args.length !== 0 && (!['resume', 'repair'].includes(args[0]) || args.length !== 2)) {
  console.error('Usage: npm run demo | npm run repair -- <policy.json> | npm run resume -- <run-id>');
  process.exitCode = 2;
} else {
  try {
    const root = process.cwd();
    const onStart = (runId: string) => console.error(`Tywin run: ${runId}`);
    const externalResume = args[0] === 'resume' && validRunId(args[1]) && existsSync(join(root, '.tywin', args[1], 'external.json'));
    const result = args[0] === 'repair' ? await repairRepository(root, { onStart, policyFile: args[1] }) :
      externalResume ? await repairRepository(root, { onStart, runId: args[1] }) :
      await runMaintenance(root, undefined, { onStart, runId: args[1] });
    console.log(JSON.stringify(result));
    if (result.status !== 'succeeded') process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const expected = ['invalid_run_id', 'unknown_run_id', 'invalid_run_identity', 'invalid_checkpoint_identity', 'maintenance_in_progress',
      'invalid_external_policy', 'unauthorized_repository', 'authorization_must_name_git_root', 'git_command_failed', 'invalid_commit', 'queue_run_requires_matching_job'];
    console.error(expected.includes(message) ? `Tywin: ${message}` : 'Tywin could not complete the workflow. Check the sample and .tywin run artifacts.');
    process.exitCode = 1;
  }
}
