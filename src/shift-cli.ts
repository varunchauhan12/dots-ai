import { githubClient } from './github.ts';
import { createQueue, errorCode } from './queue.ts';
import { readJson } from './recovery.ts';
import { createShift } from './shift.ts';

const [command, value, ...extra] = process.argv.slice(2);
if (!value || extra.length || !['start', 'stop', 'inspect', 'resume'].includes(command)) {
  console.error('Usage: npm run shift -- start <config.json> | stop <shift-id> | inspect <shift-id> | resume <shift-id>');
  process.exitCode = 2;
} else {
  const root = process.cwd();
  const queue = createQueue(root, githubClient());
  const shift = createShift(root, queue);
  try {
    if (command === 'stop') shift.stop(value);
    else {
      const result = command === 'inspect' ? shift.inspect(value) : command === 'resume' ? await shift.resume(value) :
        await shift.start(readJson<unknown>(value), (id) => console.error(`Tywin shift: ${id}`));
      console.log(JSON.stringify(result, null, 2));
      if (command !== 'inspect' && 'shiftId' in result) {
        // Report the recorded delivery outcome; the CLI never resends a brief.
        for (const delivery of Object.values(shift.notifications(result.shiftId)?.deliveries ?? {})) {
          console.error(`Tywin notification: ${delivery.channel} ${delivery.status}${delivery.reason ? ` (${delivery.reason})` : ''}`);
        }
      }
    }
  } catch (error) {
    console.error(`Tywin shift: ${errorCode(error)}`);
    process.exitCode = 1;
  } finally { queue.close(); }
}
