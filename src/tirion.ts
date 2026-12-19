import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from '@future-agi/omega-core';

const schema = {
  type: 'object',
  properties: { usersPath: { type: 'string' } },
  required: ['usersPath'],
  additionalProperties: false,
};

export type Proposal =
  | { status: 'proposed'; usersPath: string }
  | { status: 'launch_failed' | 'auth_unavailable' | 'network_unavailable' | 'access_denied' | 'timed_out' | 'failed' | 'invalid_output'; exitCode?: number };

export type Worker = (input: { root: string; backend: string; frontend: string; route: string }) => Promise<Proposal>;

export function parseProposal(stdout: string): Proposal {
  try {
    const value = JSON.parse(stdout)?.structured_output;
    if (value && Object.keys(value).length === 1 && typeof value.usersPath === 'string' &&
      value.usersPath.length <= 64 && /^\/api\/(?:[a-z0-9-]+\/)*users$/.test(value.usersPath)) {
      return { status: 'proposed', usersPath: value.usersPath };
    }
  } catch {
    // The child's raw output may contain private data. Never log it.
  }
  return { status: 'invalid_output' };
}

export const tirionWorker: Worker = async ({ root, backend, frontend, route }) => {
  const task = [
    'The frontend users contract test returned HTTP 404. Propose a correction to the frontend route constant only.',
    'Return the new usersPath in the requested JSON schema. Do not use tools or write files.',
    JSON.stringify({ 'backend.ts': backend, 'frontend.ts': frontend, 'users-path.ts': route }),
  ].join('\n');
  const sandbox = new LocalSandbox({ mode: 'local', root, inheritEnv: false });
  try {
    const result = await new CommandSubagentRunner().run({
      task,
      stdin: '',
      sandbox,
      profile: createShellSubagentProfile({
        id: 'tirion-route-repair',
        command: 'tirion',
        args: [
          '--access', 'workspace', '--deny-tool', '*', '--no-subagents', '--no-memory-auto-save',
          '--ephemeral', '--prompt-permission-mode', 'fail-on-ask', '--timeout', '45',
          '--format', 'result-json', '--output-schema', JSON.stringify(schema),
          '--output-schema-retries', '0', '--prompt', task,
        ],
        timeoutMs: 55_000,
      }),
    });
    if (result.status === 'succeeded') return parseProposal(result.stdout);
    const exitCode = result.exitCode;
    const diagnostic = `${result.stderr}\n${result.stdout}`;
    if (result.timedOut || exitCode === 143) return { status: 'timed_out', exitCode };
    if (exitCode === 127 || /spawn tirion ENOENT/i.test(diagnostic)) return { status: 'launch_failed', exitCode };
    if (/operation not permitted|permission denied|permission_denied/i.test(diagnostic)) return { status: 'access_denied', exitCode };
    if (/unauthorized|\b401\b|credential|sign in|auth_required/i.test(diagnostic)) return { status: 'auth_unavailable', exitCode };
    if (exitCode === 75 || /network_unavailable|connection lost/i.test(diagnostic)) return { status: 'network_unavailable', exitCode };
    return { status: 'failed', exitCode };
  } catch {
    return { status: 'launch_failed' };
  } finally {
    await sandbox.dispose();
  }
};
