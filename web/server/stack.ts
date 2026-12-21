/**
 * Starts the complete local application: the Tywin API (unchanged, `node src/api-server.ts`
 * from the repository root) and the console server, sharing TYWIN_API_TOKEN.
 *
 *   node server/stack.ts         API + console serving web/dist
 *   node server/stack.ts --dev   API + console with Vite HMR
 *
 * If something already listens on the API port, it is reused instead of starting a second API.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { connect } from 'node:net';
import { resolve } from 'node:path';

const repositoryRoot = resolve(import.meta.dirname, '..', '..');
const webRoot = resolve(import.meta.dirname, '..');
const dev = process.argv.includes('--dev');
const apiPort = Number(process.env.TYWIN_API_PORT ?? '4317');
const children: ChildProcess[] = [];

function listening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('error', () => done(false));
  });
}

function run(name: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = (stream: NodeJS.ReadableStream, target: NodeJS.WriteStream) => {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) target.write(`${name.padEnd(7)}| ${line}\n`);
    });
  };
  prefix(child.stdout!, process.stdout);
  prefix(child.stderr!, process.stderr);
  child.on('exit', (code) => {
    console.log(`${name.padEnd(7)}| exited with code ${code ?? 'signal'}`);
    shutdown(code ?? 1);
  });
  children.push(child);
  return child;
}

let stopping = false;
function shutdown(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500).unref();
}

async function main() {
  if (!process.env.TYWIN_API_TOKEN) {
    console.error('TYWIN_API_TOKEN is required. See web/README.md.');
    process.exit(1);
  }
  if (await listening(apiPort)) {
    console.log(`stack  | Reusing the Tywin API already listening on 127.0.0.1:${apiPort}. It must use the same TYWIN_API_TOKEN.`);
  } else {
    run('api', ['src/api-server.ts'], repositoryRoot, { ...process.env, TYWIN_API_PORT: String(apiPort) });
    for (let attempt = 0; attempt < 50 && !(await listening(apiPort)); attempt++) await new Promise((r) => setTimeout(r, 200));
  }
  // The webhook credential is backend-only: the console process never receives it.
  const { TYWIN_DISCORD_WEBHOOK_URL: _webhook, TYWIN_PUBLICATION_CONFIG: _publication, ...consoleEnv } = process.env;
  run('console', ['server/main.ts', ...(dev ? ['--dev'] : [])], webRoot, {
    ...consoleEnv,
    TYWIN_API_URL: process.env.TYWIN_API_URL ?? `http://127.0.0.1:${apiPort}`,
  });
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => shutdown(0));
void main();
