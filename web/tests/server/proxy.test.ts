import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { securityHeaders, validateToken, validateUpstream } from '../../server/proxy.ts';
import { close, listen, send, startProxy, TOKEN } from './helpers.ts';

interface Seen { method: string; url: string; headers: IncomingHttpHeaders; body: string }

let upstream: Server;
let upstreamUrl: string;
let seen: Seen[];
let proxy: Awaited<ReturnType<typeof startProxy>>;
let sseClosed: Promise<void>;
let markSseClosed: () => void;

beforeEach(async () => {
  seen = [];
  sseClosed = new Promise((resolve) => { markSseClosed = resolve; });
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (req.url === '/api/') {
        const ok = req.headers.authorization === `Bearer ${TOKEN}`;
        res.writeHead(ok ? 404 : 401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: ok ? 'not_found' : 'unauthorized' }));
      } else if (req.url?.endsWith('/events')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(': connected\n\nid: 10\nevent: execution\ndata: {"kind":"shift.started"}\n\n');
        res.on('close', () => markSseClosed());
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/json', 'Set-Cookie': 'session=leak', 'WWW-Authenticate': 'Bearer', 'X-Internal': 'secret',
          'Content-Disposition': 'attachment; filename="repair.diff"',
        });
        res.end(JSON.stringify({ ok: true, path: req.url }));
      }
    });
  });
  const port = await listen(upstream);
  upstreamUrl = `http://127.0.0.1:${port}`;
  proxy = await startProxy(upstreamUrl);
});

afterEach(async () => {
  await close(proxy.server);
  await close(upstream);
});

const host = () => `127.0.0.1:${proxy.port}`;

describe('forwarding', () => {
  it('injects the bearer token and strips browser credentials', async () => {
    const response = await send(proxy.port, {
      path: '/api/jobs?repository=acme%2Fstock',
      headers: { Host: host(), Authorization: 'Bearer attacker-supplied', Cookie: 'a=b', Origin: proxy.origin, 'Sec-Fetch-Site': 'same-origin', 'X-Forwarded-For': '1.2.3.4', 'X-Tywin-Approval': 'must-not-forward' },
    });
    expect(response.status).toBe(200);
    const [request] = seen;
    expect(request!.url).toBe('/api/jobs?repository=acme%2Fstock');
    expect(request!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request!.headers.cookie).toBeUndefined();
    expect(request!.headers.origin).toBeUndefined();
    expect(request!.headers['sec-fetch-site']).toBeUndefined();
    expect(request!.headers['x-forwarded-for']).toBeUndefined();
    expect(request!.headers['x-tywin-approval']).toBeUndefined();
  });

  it('passes only allowlisted response headers and never echoes the token', async () => {
    const response = await send(proxy.port, { path: '/api/jobs/1/diff', headers: { Host: host() } });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(response.headers['x-internal']).toBeUndefined();
    expect(response.headers['content-disposition']).toBe('attachment; filename="repair.diff"');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(response)).not.toContain(TOKEN);
  });

  it('forwards same-origin JSON mutations with their body', async () => {
    const response = await send(proxy.port, {
      method: 'POST', path: '/api/shifts',
      headers: { Host: host(), Origin: proxy.origin, 'Sec-Fetch-Site': 'same-origin', 'X-Tywin-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repositories: ['acme/stock'] }),
    });
    expect(response.status).toBe(200);
    expect(seen[0]).toMatchObject({ method: 'POST', body: '{"repositories":["acme/stock"]}' });
    expect(seen[0]!.headers['content-type']).toBe('application/json');
  });

  it('streams SSE incrementally, forwards Last-Event-ID and closes upstream when the browser disconnects', async () => {
    const { request } = await import('node:http');
    const firstChunk = await new Promise<string>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: proxy.port, path: '/api/shifts/shift-1/events', headers: { Host: host(), 'Last-Event-ID': '7', Accept: 'text/event-stream' } }, (res) => {
        expect(res.headers['content-type']).toContain('text/event-stream');
        res.once('data', (chunk: Buffer) => { resolve(chunk.toString('utf8')); req.destroy(); });
      });
      req.on('error', () => {});
      req.once('error', reject);
      req.end();
    });
    expect(firstChunk).toContain(': connected');
    expect(seen[0]!.headers['last-event-id']).toBe('7');
    await sseClosed;
  });
});

describe('request checks', () => {
  it('refuses a foreign Host header (DNS rebinding)', async () => {
    const response = await send(proxy.port, { path: '/api/jobs', headers: { Host: `evil.example:${proxy.port}` } });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body)).toEqual({ error: 'host_not_allowed' });
    expect(seen).toHaveLength(0);
  });

  it('refuses a foreign Origin, even on reads', async () => {
    const response = await send(proxy.port, { path: '/api/jobs', headers: { Host: host(), Origin: 'https://evil.example' } });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body).error).toBe('origin_not_allowed');
  });

  it.each(['cross-site', 'same-site'])('refuses Sec-Fetch-Site: %s', async (site) => {
    const response = await send(proxy.port, { path: '/api/jobs', headers: { Host: host(), 'Sec-Fetch-Site': site } });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body).error).toBe('cross_site_request');
  });

  it.each([
    ['without an Origin', { 'X-Tywin-Console': '1' }],
    ['without the console header', { Origin: 'ORIGIN' }],
    ['from a top-level navigation', { Origin: 'ORIGIN', 'X-Tywin-Console': '1', 'Sec-Fetch-Site': 'none' }],
  ])('refuses a body-less POST %s (CSRF)', async (_label, headers) => {
    const resolved = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, value === 'ORIGIN' ? proxy.origin : value]));
    const response = await send(proxy.port, { method: 'POST', path: '/api/shifts/shift-1/stop', headers: { Host: host(), ...resolved } });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body).error).toBe('csrf_check_failed');
    expect(seen).toHaveLength(0);
  });

  it('allows only GET and POST', async () => {
    for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) {
      const response = await send(proxy.port, { method, path: '/api/jobs', headers: { Host: host(), Origin: proxy.origin } });
      expect(response.status).toBe(405);
    }
    expect(seen).toHaveLength(0);
  });

  it('caps request bodies at 32 KiB', async () => {
    const response = await send(proxy.port, {
      method: 'POST', path: '/api/repositories',
      headers: { Host: host(), Origin: proxy.origin, 'X-Tywin-Console': '1', 'Content-Type': 'application/json' },
      body: Buffer.alloc(40 * 1024, 97),
    });
    expect(response.status).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it('does not proxy paths outside /api/', async () => {
    const response = await send(proxy.port, { path: '/apix/jobs', headers: { Host: host() } });
    expect(response.body).toBe('app');
    expect(seen).toHaveLength(0);
  });
});

describe('failures and status', () => {
  it('reports an unreachable API as backend_unreachable', async () => {
    await close(upstream);
    const response = await send(proxy.port, { path: '/api/jobs', headers: { Host: host() } });
    expect(response.status).toBe(502);
    expect(JSON.parse(response.body)).toEqual({ error: 'backend_unreachable' });
    upstream = createServer();
    await listen(upstream);
  });

  it('probes reachability and token acceptance without exposing the token', async () => {
    const online = await send(proxy.port, { path: '/console/status', headers: { Host: host() } });
    expect(JSON.parse(online.body)).toMatchObject({ upstream: upstreamUrl, state: 'online' });
    expect(online.body).not.toContain(TOKEN);

    const wrong = await startProxy(upstreamUrl, { token: 'a-different-token-that-is-long-enough-123' });
    const denied = await send(wrong.port, { path: '/console/status', headers: { Host: `127.0.0.1:${wrong.port}` } });
    expect(JSON.parse(denied.body).state).toBe('unauthorized');
    await close(wrong.server);
  });

  it('logs only server-controlled route and method labels, status, and timing', async () => {
    const path = '/api/jobs/private-id?repository=secret%2Frepo';
    const response = await send(proxy.port, { path, headers: { Host: host(), Authorization: 'Bearer x' } });
    expect(response.status).toBe(200);
    expect(seen[0]?.url).toBe(path);
    await send(proxy.port, { path: '/console/status', headers: { Host: host() } });
    await send(proxy.port, { method: 'DELETE', path, headers: { Host: host() } });
    expect(proxy.logs).toEqual([
      expect.stringMatching(/^GET \/api\/\* 200 \d+ms$/),
      expect.stringMatching(/^GET \/console\/status 200 \d+ms$/),
      expect.stringMatching(/^OTHER \/api\/\* 405 \d+ms$/),
    ]);
  });
});

describe('configuration', () => {
  it('accepts only loopback http upstreams', () => {
    expect(validateUpstream('http://127.0.0.1:4317').origin).toBe('http://127.0.0.1:4317');
    expect(validateUpstream('http://localhost:4317').hostname).toBe('localhost');
    for (const bad of ['https://127.0.0.1:4317', 'http://10.0.0.5:4317', 'http://example.com', 'http://127.0.0.1:4317/api', 'http://user:pass@127.0.0.1:4317']) {
      expect(() => validateUpstream(bad)).toThrow('invalid_api_url');
    }
  });

  it('validates tokens with the API rules', () => {
    expect(() => validateToken('short')).toThrow();
    expect(() => validateToken('has space has space has space has space')).toThrow();
    expect(() => validateToken(TOKEN)).not.toThrow();
  });

  it('sends a strict CSP in production', () => {
    const csp = securityHeaders(false)['Content-Security-Policy']!;
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self'");
  });
});
