import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { routes } from '../../src/App.tsx';

export type Handler = (request: { method: string; url: URL; body: unknown; headers: Headers }) => Response | Promise<Response>;
export interface Call { method: string; path: string; search: string; headers: Headers; body: unknown }

export const json = (value: unknown, status = 200) => Response.json(value, { status });

/** An SSE response that emits the given frames and then stays open, like the real API. */
export function sse(frames: { id: number; event: object }[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(': connected\n\n'));
      for (const { id, event } of frames) controller.enqueue(encoder.encode(`id: ${id}\nevent: execution\ndata: ${JSON.stringify(event)}\n\n`));
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

const DEFAULTS: Record<string, Handler> = {
  'GET /console/status': () => json({ upstream: 'http://127.0.0.1:4317', state: 'online', latencyMs: 3, checkedAt: new Date().toISOString() }),
  'GET /api/shifts': () => json([]),
  'GET /api/repositories': () => json([]),
  'GET /api/jobs': () => json([]),
};

/** Routes fetch by "METHOD /path" to handlers; unknown routes return the API's 404 shape. */
export function installApi(handlers: Record<string, Handler> = {}) {
  const routes = { ...DEFAULTS, ...handlers };
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://127.0.0.1:4318');
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init.headers);
    calls.push({ method, path: url.pathname, search: url.search, headers, body });
    const handler = routes[`${method} ${url.pathname}`];
    if (handler) return handler({ method, url, body, headers });
    if (method === 'GET' && /^\/api\/jobs\/\d+\/publication$/.test(url.pathname)) return json({ error: 'publication_disabled' }, 503);
    return json({ error: 'not_found' }, 404);
  });
  return calls;
}

export function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}
