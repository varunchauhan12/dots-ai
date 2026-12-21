import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { consoleConfiguration, createConsoleServer } from '../../server/main.ts';
import { close, listen, send, TOKEN } from './helpers.ts';

const consoleHost = '127.0.0.1:4318';

function fixtureDist() {
  const directory = mkdtempSync(join(tmpdir(), 'tywin-console-'));
  return { directory, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

describe('console server configuration', () => {
  it('checks configuration and removes sensitive environment values before loading the app', () => {
    const env = { TYWIN_API_TOKEN: TOKEN, TYWIN_DISCORD_WEBHOOK_URL: 'test credential' };
    expect(consoleConfiguration(env)).toMatchObject({ token: TOKEN, upstream: { origin: 'http://127.0.0.1:4317' }, port: 4318 });
    expect(env).toEqual({});
    expect(consoleConfiguration({ TYWIN_API_TOKEN: TOKEN, TYWIN_WEB_PORT: '8000', TYWIN_API_URL: 'http://localhost:8001' }))
      .toMatchObject({ upstream: { origin: 'http://localhost:8001' }, port: 8000 });
  });

  it('rejects missing credentials, a non-loopback upstream, and invalid ports', () => {
    expect(() => consoleConfiguration({})).toThrow('TYWIN_API_TOKEN is missing or invalid');
    expect(() => consoleConfiguration({ TYWIN_API_TOKEN: TOKEN, TYWIN_API_URL: 'http://example.invalid' })).toThrow('must be a loopback');
    for (const port of ['0', '65536', '1.5']) {
      expect(() => consoleConfiguration({ TYWIN_API_TOKEN: TOKEN, TYWIN_WEB_PORT: port })).toThrow('TYWIN_WEB_PORT must be an integer');
    }
  });
});

describe('production console HTTP server', () => {
  it('fails closed when the production build is missing', async () => {
    const { directory, cleanup } = fixtureDist();
    try {
      await expect(createConsoleServer(consoleConfiguration({ TYWIN_API_TOKEN: TOKEN }), false, directory)).rejects.toThrow('web/dist is missing');
    } finally { cleanup(); }
  });

  it('serves the app and assets with production headers and enforces the host check before proxying', async () => {
    const { directory, cleanup } = fixtureDist();
    const dist = join(directory, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(directory, 'outside.txt'), 'not public');
    writeFileSync(join(dist, 'index.html'), '<html>Tywin fixture</html>');
    writeFileSync(join(dist, 'assets', 'app.js'), 'export {};');
    writeFileSync(join(dist, 'assets', 'other.dat'), 'binary fixture');
    const received = vi.fn();
    const upstream = createServer((req, res) => {
      received(req.url, req.headers.authorization);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    });
    let server: Awaited<ReturnType<typeof createConsoleServer>> | undefined;
    try {
      const upstreamPort = await listen(upstream);
      server = await createConsoleServer(consoleConfiguration({ TYWIN_API_TOKEN: TOKEN, TYWIN_API_URL: `http://127.0.0.1:${upstreamPort}` }), false, dist);
      const port = await listen(server);
      const request = (path: string, method = 'GET', host = consoleHost) => send(port, { path, method, headers: { Host: host } });
      expect(await request('/api/jobs', 'GET', 'foreign.invalid')).toMatchObject({ status: 403, body: 'Host not allowed.' });
      expect(received).not.toHaveBeenCalled();
      expect(await request('/api/jobs')).toMatchObject({ status: 200, body: '{"ok":true}' });
      expect(received).toHaveBeenCalledExactlyOnceWith('/api/jobs', `Bearer ${TOKEN}`);
      expect(await request('/')).toMatchObject({ status: 200, body: '<html>Tywin fixture</html>', headers: { 'cache-control': 'no-cache', 'content-type': 'text/html; charset=utf-8' } });
      const app = await request('/pull-requests?scope=all');
      expect(app.body).toBe('<html>Tywin fixture</html>');
      expect(app.headers['content-security-policy']).toContain("script-src 'self';");
      expect(await request('/assets/app.js')).toMatchObject({ status: 200, body: 'export {};', headers: { 'cache-control': 'public, max-age=31536000, immutable', 'content-type': 'text/javascript; charset=utf-8' } });
      expect(await request('/assets/other.dat', 'HEAD')).toMatchObject({ status: 200, body: '', headers: { 'content-type': 'application/octet-stream' } });
      expect(await request('/%2e%2e/outside.txt')).toMatchObject({ status: 200, body: '<html>Tywin fixture</html>' });
      expect(await request('/%zz')).toMatchObject({ status: 400 });
      expect(await request('/', 'POST')).toMatchObject({ status: 405 });
    } finally {
      if (server) await close(server);
      await close(upstream);
      cleanup();
    }
  });
});
