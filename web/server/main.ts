/**
 * Tywin console server.
 *
 *   node server/main.ts         Serve the production build from web/dist.
 *   node server/main.ts --dev   Serve the app through Vite (HMR) in middleware mode.
 *
 * Environment:
 *   TYWIN_API_TOKEN  Required. The same bearer token the Tywin API was started with.
 *   TYWIN_API_URL    Loopback origin of the Tywin API. Default http://127.0.0.1:4317.
 *   TYWIN_WEB_PORT   Port for this console. Default 4318. Always binds 127.0.0.1.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createProxy, securityHeaders, validateToken, validateUpstream } from './proxy.ts';

const webRoot = resolve(import.meta.dirname, '..');

export function consoleConfiguration(env = process.env) {
  const token = env.TYWIN_API_TOKEN ?? '';
  try { validateToken(token); } catch { throw new Error('TYWIN_API_TOKEN is missing or invalid (32-256 characters of A-Z a-z 0-9 _ ~ + . / = -).'); }
  let upstream: URL;
  try { upstream = validateUpstream(env.TYWIN_API_URL ?? 'http://127.0.0.1:4317'); }
  catch { throw new Error('TYWIN_API_URL must be a loopback http origin, for example http://127.0.0.1:4317.'); }
  const port = Number(env.TYWIN_WEB_PORT ?? '4318');
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new Error('TYWIN_WEB_PORT must be an integer between 1 and 65535.');
  // Keep the token out of the environment of anything this process loads or spawns (Vite, plugins).
  delete env.TYWIN_API_TOKEN;
  // The console never sends notifications; drop backend-only notification credentials if inherited.
  delete env.TYWIN_DISCORD_WEBHOOK_URL;
  delete env.TYWIN_PUBLICATION_CONFIG;
  return { token, upstream, port };
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json', '.png': 'image/png',
};

function staticHandler(directory: string) {
  const index = join(directory, 'index.html');
  if (!existsSync(index)) throw new Error('web/dist is missing. Run `npm run build` in web/ first, or start with --dev.');
  return (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    let pathname: string;
    try { pathname = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/'); }
    catch { res.writeHead(400).end(); return; }
    const candidate = normalize(join(directory, pathname));
    const inside = candidate === directory || candidate.startsWith(directory + sep);
    const file = inside && existsSync(candidate) && statSync(candidate).isFile() ? candidate : index;
    const immutable = file.includes(`${sep}assets${sep}`);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
  };
}

export async function createConsoleServer({ token, upstream, port }: ReturnType<typeof consoleConfiguration>, dev: boolean, directory = join(webRoot, 'dist')) {
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  // Onboarding clones and fetches a repository, which can take a few minutes on a slow link.
  const proxy = createProxy({ upstream, token, allowedHosts, requestTimeoutMs: 240_000, log: (line) => console.log(`[console] ${line}`) });
  const headers = securityHeaders(dev);

  let app: (req: IncomingMessage, res: ServerResponse) => void = () => {};
  const server = createServer(async (req, res) => {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    if (!proxy.hostAllowed(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Host not allowed.');
      return;
    }
    if (await proxy.handle(req, res)) return;
    app(req, res);
  });

  if (dev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      configFile: join(webRoot, 'vite.config.ts'),
      appType: 'spa',
      server: { middlewareMode: true, hmr: { server } },
    });
    app = (req, res) => vite.middlewares(req, res);
  } else {
    app = staticHandler(directory);
  }
  return server;
}

async function main() {
  const dev = process.argv.includes('--dev');
  const config = consoleConfiguration();
  const { port, upstream } = config;
  const server = await createConsoleServer(config, dev);
  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(error.code === 'EADDRINUSE' ? `[console] Port ${port} is already in use. Set TYWIN_WEB_PORT.` : '[console] Server error.');
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[console] Tywin console on http://127.0.0.1:${port} (${dev ? 'development' : 'production'})`);
    console.log(`[console] Proxying /api to ${upstream.origin} with a server-side bearer token`);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { server.close(); process.exit(0); });
}

if (process.argv[1] === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(`[console] ${error instanceof Error ? error.message : 'Startup failed.'}`);
    process.exitCode = 1;
  });
}
