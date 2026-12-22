import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from '../../src/components/Dialog.tsx';

function Form({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Start a maintenance shift" onClose={onClose}>
      <input aria-label="First" />
      <input aria-label="Later" />
    </Dialog>
  );
}

describe('Dialog', () => {
  it('keeps focus where the user is when the parent re-renders with a new onClose', async () => {
    const closed = vi.fn();
    const view = render(<Form onClose={() => closed('first')} />);
    expect(screen.getByLabelText('First')).toHaveFocus();
    await userEvent.click(screen.getByLabelText('Later'));
    // A data refresh in the parent passes a new inline onClose on every render.
    view.rerender(<Form onClose={() => closed('second')} />);
    view.rerender(<Form onClose={() => closed('third')} />);
    expect(screen.getByLabelText('Later')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(closed).toHaveBeenCalledExactlyOnceWith('third');
  });
});
