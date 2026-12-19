import { runMaintenance } from './workflow.ts';

const args = process.argv.slice(2);
if (args.length !== 0 && (args[0] !== 'resume' || args.length !== 2)) {
  console.error('Usage: npm run demo | npm run resume -- <run-id>');
  process.exitCode = 2;
} else {
  try {
    const result = await runMaintenance(process.cwd(), undefined, {
      runId: args[1], onStart: (runId) => console.error(`Tywin run: ${runId}`),
    });
    console.log(JSON.stringify(result));
    if (result.status !== 'succeeded') process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const expected = ['invalid_run_id', 'unknown_run_id', 'invalid_run_identity', 'invalid_checkpoint_identity', 'maintenance_in_progress'];
    console.error(expected.includes(message) ? `Tywin: ${message}` : 'Tywin could not complete the workflow. Check the sample and .tywin run artifacts.');
    process.exitCode = 1;
  }
}
