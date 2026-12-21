import { githubClient } from './github.ts';
import { createQueue, errorCode } from './queue.ts';

const usage = 'npm run queue -- register <owner/repo> <policy.json> | pause <owner/repo> | enable <owner/repo> | discover [owner/repo] | sonar <owner/repo> <project-key|--off> [branch] | status | work <job-id> <head-sha>';

export async function runQueueCommand(queue: ReturnType<typeof createQueue>, [command, ...args]: string[]) {
    switch (command) {
      case 'register': if (args.length === 2) return { data: await queue.register(args[0], args[1]), exitCode: 0 }; break;
      case 'sonar': if (args.length === 2 || args.length === 3) return { data: await queue.configureSonar(args[0], args[1], args[2]), exitCode: 0 }; break;
      case 'pause':
      case 'enable': if (args.length === 1) return { data: await queue.setEnabled(args[0], command === 'enable'), exitCode: 0 }; break;
      case 'discover': if (args.length <= 1) {
        const result = await queue.discover(args[0]);
        return { data: result, exitCode: result.some((item) => item.error) ? 1 : 0 };
      } break;
      case 'status': if (args.length === 0) return { data: await queue.status(), exitCode: 0 }; break;
      case 'work': if (args.length === 2 && /^[1-9][0-9]*$/.test(args[0])) {
        const job = await queue.work(Number(args[0]), args[1]);
        return { data: job, exitCode: job.current && ['healthy', 'repaired'].includes(job.status) ? 0 : 1 };
      } break;
    }
    return { exitCode: 2, usage };
}

if (process.argv[1] === import.meta.filename) {
  try {
    const queue = createQueue(process.cwd(), githubClient());
    try {
      const result = await runQueueCommand(queue, process.argv.slice(2));
      if (result.usage) console.error(result.usage);
      else console.log(JSON.stringify(result.data, null, 2));
      process.exitCode = result.exitCode;
    } finally { queue.close(); }
  } catch (error) {
    console.error(`Tywin queue: ${errorCode(error)}`);
    process.exitCode = 1;
  }
}
