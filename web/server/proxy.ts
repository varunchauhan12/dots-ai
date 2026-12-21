/**
 * Loopback proxy between the Tywin console and the local Tywin API.
 *
 * The bearer token lives only in this process. The browser never sees it: requests to
 * /api/* are checked (Host, Origin, Sec-Fetch-Site, CSRF header), stripped of every
 * browser-supplied credential header, and forwarded with `Authorization: Bearer <token>`.
 * Responses are passed through with an allowlisted set of headers, and SSE bodies are
 * streamed without buffering.
 *
 * Nothing in this file logs headers, bodies or the token.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

export const CONSOLE_HEADER = 'x-tywin-console';
const TOKEN_PATTERN = /^[A-Za-z0-9_~+./=-]{32,256}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'last-event-id'] as const;
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'content-disposition', 'cache-control'] as const;

export interface ProxyOptions {
  /** Origin of the Tywin API, e.g. http://127.0.0.1:4317. Must be loopback. */
  upstream: URL;
  token: string;
  /** Host header values this console accepts, e.g. ["127.0.0.1:4318", "localhost:4318"]. */
  allowedHosts: string[];
  maxBodyBytes?: number;
  requestTimeoutMs?: number;
  log?: (line: string) => void;
  /** Upstream fetch implementation, captured once at creation. */
  fetch?: typeof fetch;
}

export interface ConsoleStatus {
  upstream: string;
  state: 'online' | 'unauthorized' | 'unreachable';
  latencyMs: number | null;
  checkedAt: string;
}

export function validateToken(token: string): void {
  if (!TOKEN_PATTERN.test(token)) throw new Error('invalid_api_token');
}

export function validateUpstream(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.pathname !== '/' || url.search || url.username || url.password) {
    throw new Error('invalid_api_url');
  }
  return url;
}

export function securityHeaders(dev: boolean): Record<string, string> {
  const script = dev ? "'self' 'unsafe-inline'" : "'self'";
  const connect = dev ? "'self' ws: wss:" : "'self'";
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    // xterm.js and React style attributes need inline styles; scripts stay same-origin.
    'Content-Security-Policy': `default-src 'self'; script-src ${script}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src ${connect}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`,
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function createProxy(options: ProxyOptions) {
  validateToken(options.token);
  const upstream = validateUpstream(options.upstream.href);
  const token = options.token;
  const allowedHosts = new Set(options.allowedHosts.map((host) => host.toLowerCase()));
  const allowedOrigins = new Set([...allowedHosts].map((host) => `http://${host}`));
  const maxBodyBytes = options.maxBodyBytes ?? 32 * 1024;
  const requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
  const log = options.log ?? (() => {});
  const upstreamFetch = options.fetch ?? globalThis.fetch;

  /** DNS-rebinding defense: applies to every request the console server receives. */
  function hostAllowed(req: IncomingMessage): boolean {
    const host = header(req, 'host')?.toLowerCase();
    return host !== undefined && allowedHosts.has(host);
  }

  /** Returns an error code if the request must be refused, or null if it may proceed. */
  function refusal(req: IncomingMessage): { status: number; error: string } | null {
    if (!hostAllowed(req)) return { status: 403, error: 'host_not_allowed' };
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'POST') return { status: 405, error: 'method_not_allowed' };
    const origin = header(req, 'origin');
    if (origin !== undefined && !allowedOrigins.has(origin)) return { status: 403, error: 'origin_not_allowed' };
    const site = header(req, 'sec-fetch-site');
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return { status: 403, error: 'cross_site_request' };
    if (method === 'POST') {
      // Body-less POSTs (stop, resume, enable, pause) are "simple" requests that a foreign page could
      // send without a preflight. Require a same-origin Origin plus a custom header, which forces a
      // CORS preflight this server never approves.
      if (origin === undefined || header(req, CONSOLE_HEADER) !== '1' || (site !== undefined && site !== 'same-origin')) {
        return { status: 403, error: 'csrf_check_failed' };
      }
    }
    return null;
  }

  async function readBody(req: IncomingMessage): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > maxBodyBytes) return null;
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  async function probe(): Promise<ConsoleStatus> {
    const started = performance.now();
    const checkedAt = new Date().toISOString();
    try {
      // Authentication runs before routing on the Tywin API, so an unknown path returns 404 when the
      // token is accepted and 401 when it is not, without touching the queue or any artifact.
      const response = await upstreamFetch(new URL('/api/', upstream), {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3_000),
      });
      await response.body?.cancel();
      const latencyMs = Math.round(performance.now() - started);
      return { upstream: upstream.origin, state: response.status === 401 ? 'unauthorized' : 'online', latencyMs, checkedAt };
    } catch {
      return { upstream: upstream.origin, state: 'unreachable', latencyMs: null, checkedAt };
    }
  }

  async function forward(req: IncomingMessage, res: ServerResponse) {
    const target = new URL(upstream.origin + (req.url ?? '/'));
    if (target.origin !== upstream.origin || !target.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not_found' });

    const headers = new Headers({ Authorization: `Bearer ${token}` });
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = header(req, name);
      if (value !== undefined) headers.set(name, value);
    }

    let body: Uint8Array<ArrayBuffer> | undefined;
    if (req.method === 'POST') {
      const data = await readBody(req);
      if (data === null) return sendJson(res, 413, { error: 'body_too_large' });
      body = new Uint8Array(data);
    }

    const isStream = req.method === 'GET' && target.pathname.endsWith('/events');
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.on('close', abort);
    const timer = isStream ? undefined : setTimeout(abort, requestTimeoutMs);

    let response: Response;
    try {
      response = await upstreamFetch(target, { method: req.method, headers, body, signal: controller.signal, redirect: 'manual' });
    } catch {
      clearTimeout(timer);
      res.off('close', abort);
      if (res.destroyed) return;
      return sendJson(res, controller.signal.aborted ? 504 : 502, { error: controller.signal.aborted ? 'backend_timeout' : 'backend_unreachable' });
    }
    clearTimeout(timer);

    const responseHeaders: Record<string, string> = { 'Cache-Control': 'no-store' };
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value !== null) responseHeaders[name] = value;
    }
    if (isStream && response.ok) responseHeaders['X-Accel-Buffering'] = 'no';
    res.writeHead(response.status, responseHeaders);
    if (isStream) res.flushHeaders();
    if (!response.body) return res.end();

    const stream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    await new Promise<void>((resolve) => res.on('close', resolve));
    res.off('close', abort);
  }

  /**
   * Handles /api/* and /console/status. Returns false for any other path so the caller can serve
   * the application (static files or Vite).
   */
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (!path.startsWith('/api/') && path !== '/console/status') return false;
    const started = performance.now();
    const denied = refusal(req);
    if (denied) {
      sendJson(res, denied.status, { error: denied.error });
    } else if (path === '/console/status') {
      if (req.method !== 'GET') sendJson(res, 405, { error: 'method_not_allowed' });
      else sendJson(res, 200, await probe());
    } else {
      try {
        await forward(req, res);
      } catch {
        sendJson(res, 502, { error: 'backend_unreachable' });
      }
    }
    // Log only server-controlled labels. The request target can contain private data or log delimiters.
    const methodLabel = req.method === 'GET' ? 'GET' : req.method === 'POST' ? 'POST' : 'OTHER';
    const routeLabel = path === '/console/status' ? '/console/status' : '/api/*';
    log(`${methodLabel} ${routeLabel} ${res.statusCode} ${Math.round(performance.now() - started)}ms`);
    return true;
  }

  return { handle, hostAllowed, probe };
}
