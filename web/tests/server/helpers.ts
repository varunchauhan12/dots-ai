import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createProxy, type ProxyOptions } from '../../server/proxy.ts';

export const TOKEN = 'console-test-token-0123456789-abcdefghijklmnop';

export async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

export async function close(server: Server) {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** Starts the console proxy (API routes only) in front of `upstream`. */
export async function startProxy(upstream: string, overrides: Partial<ProxyOptions> = {}) {
  const logs: string[] = [];
  let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | null = null;
  const server = createServer(async (req, res) => {
    if (!handler || !(await handler(req, res))) res.writeHead(404).end('app');
  });
  const port = await listen(server);
  const proxy = createProxy({ upstream: new URL(upstream), token: TOKEN, allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
    log: (line) => logs.push(line), ...overrides });
  handler = proxy.handle;
  return { server, port, logs, origin: `http://127.0.0.1:${port}` };
}

export interface RawResponse { status: number; headers: IncomingHttpHeaders; body: string }

/** Low-level request so tests can set Host, Origin and Sec-Fetch-* exactly as a browser (or attacker) would. */
export function send(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}
