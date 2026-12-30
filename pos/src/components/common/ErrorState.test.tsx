import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ErrorState from './ErrorState';

describe('ErrorState', () => {
  it('says it failed and retries', async () => {
    const onRetry = vi.fn();
    render(<ErrorState onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load this');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('takes its own wording and has no button without a retry', () => {
    render(<ErrorState title="Failed to load orders" description="Server said no" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Server said no');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
