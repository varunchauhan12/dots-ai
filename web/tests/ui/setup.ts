import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetEventStreams } from '../../src/api/sse.ts';

// xterm.js needs canvas and layout APIs jsdom lacks; render the same formatted lines as text instead.
vi.mock('../../src/components/Terminal.tsx', async () => {
  const { plainLine } = await import('../../src/lib/events.ts');
  const { createElement } = await import('react');
  return {
    EventTerminal: ({ events, source }: { events: Parameters<typeof plainLine>[0][]; source: string }) =>
      createElement('pre', { 'data-testid': 'event-terminal', 'aria-label': source }, events.map(plainLine).join('\n')),
  };
});

afterEach(() => {
  cleanup();
  resetEventStreams();
  vi.unstubAllGlobals();
});
