import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { createApi } from '../../../src/api.ts';
import { job, repository } from './fixture.ts';
import { writeHistory } from './fixture-history.ts';
import { writeRun } from './fixture-run.ts';
import { writeShift } from './fixture-shift.ts';
import { TOKEN } from './helpers.ts';

/** Serves the real Tywin API over loopback HTTP with stubbed queue and scheduler effects. */
export async function startBackend() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-web-'));
  writeHistory(writeRun(root));
  const shiftFiles = writeShift(root);
  const calls: string[] = [];
  const queue = {
    status: async () => ({ repositories: [repository], jobs: [job] }),
    register: async () => { calls.push('register'); return repository; },
    setEnabled: async (_name: string, enabled: boolean) => { calls.push(enabled ? 'enable' : 'pause'); return { ...repository, enabled }; },
  };
  let finishResume: () => void = () => {};
  type Shift = Parameters<typeof createApi>[0]['shift'];
  type Brief = Awaited<ReturnType<Shift['resume']>>;
  const shift: Shift = {
    // Records the config the real API validated, then refuses like a held scheduler lock; nothing starts.
    start: async (config) => { calls.push(`start:${JSON.stringify(config)}`); throw new Error('shift_scheduler_busy'); },
    // The stub never publishes a brief; the API only awaits settlement, not the value.
    resume: async (id, accepted) => {
      calls.push(`resume:${id}`);
      accepted?.(id);
      await new Promise<void>((r) => { finishResume = r; });
      return null as unknown as Brief;
    },
    stop: (id) => { calls.push(`stop:${id}`); shiftFiles.storage.stop(id); },
  };
  const app = createApi({ root, token: TOKEN, policies: new Map([['stockroom', '/trusted/policy.json']]), queue, shift, pollMs: 5 });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const instance = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(instance));
  });
  const { port } = server.address() as AddressInfo;
  const stop = async () => {
    finishResume();
    (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  };
  return { url: `http://127.0.0.1:${port}`, root, calls, shiftDirectory: shiftFiles.directory, stop };
}
