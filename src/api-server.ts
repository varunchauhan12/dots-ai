import { dirname, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { createApi, policyIdPattern, validateApiToken } from './api.ts';
import { githubClient } from './github.ts';
import { createQueue } from './queue.ts';
import { readJson } from './recovery.ts';
import { createShift } from './shift.ts';

function policiesFrom(file?: string) {
  if (!file) return new Map<string, string>();
  const data = readJson<Record<string, unknown>>(file);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid_policy_registry');
  return new Map(Object.entries(data).map(([id, path]) => {
    if (!policyIdPattern.test(id) || typeof path !== 'string' || !path.trim()) throw new Error('invalid_policy_registry');
    return [id, resolve(dirname(file), path)];
  }));
}

try {
  const token = process.env.TYWIN_API_TOKEN ?? '';
  validateApiToken(token);
  if (token === process.env.GH_TOKEN || token === process.env.GITHUB_TOKEN) throw new Error('invalid_api_token');
  const port = Number(process.env.TYWIN_API_PORT ?? '4317');
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('invalid_api_port');
  const policies = policiesFrom(process.env.TYWIN_API_POLICIES);
  const root = process.cwd();
  const queue = createQueue(root, githubClient());
  const api = createApi({ root, token, policies, queue, shift: createShift(root, queue) });
  const server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port }, () => console.log(`Tywin API listening on http://127.0.0.1:${port}`));
  server.on('error', () => { console.error('Tywin API could not bind to loopback.'); process.exitCode = 1; queue.close(); });
} catch {
  console.error('Tywin API configuration is invalid. Check TYWIN_API_TOKEN, TYWIN_API_PORT and TYWIN_API_POLICIES.');
  process.exitCode = 1;
}
