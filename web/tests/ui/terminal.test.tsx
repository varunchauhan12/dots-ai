import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EventTerminal } from '../../src/components/Terminal.tsx';
import { event } from './fixtures.ts';

const at = (ms: number, kind = 'shift.started') => ({ ...event(kind), timestamp: new Date(Date.now() + ms).toISOString() });

describe('EventTerminal', () => {
  it('keeps every event recorded before the view opened as history, even when replay arrives in batches', () => {
    const first = [at(-60_000), at(-50_000)];
    const view = render(<EventTerminal events={first} source="test" />);
    // A later replay batch of older events, then one event recorded after the view opened.
    const all = [...first, at(-40_000), at(-30_000), at(5_000, 'shift.finished')];
    view.rerender(<EventTerminal events={all} source="test" />);
    const log = screen.getByTestId('event-terminal');
    expect(log).toHaveTextContent(/Recorded history · 4 events/i);
    const rows = log.querySelectorAll(':scope > div[class*="gap-3"]');
    expect(rows).toHaveLength(5);
    expect([...rows].map((row) => row.hasAttribute('data-history'))).toEqual([true, true, true, true, false]);
  });
});
