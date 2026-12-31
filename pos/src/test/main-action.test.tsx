import { render, screen } from '@testing-library/react';
import { Button } from '@ury/ui';
import { describe, expect, it } from 'vitest';
import strip from '../components/UnconfirmedSend.tsx?raw';

describe('the main action of a screen', () => {
  it('takes its colour from the one action token', () => {
    render(<Button>Pay</Button>);
    expect(screen.getByRole('button')).toHaveClass('bg-action');
  });

  it('is never in the strip about an unconfirmed order, which stands above pages with their own', () => {
    const buttons = strip.match(/<Button\b.*/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.filter((b) => !b.includes('variant="outline"'))).toEqual([]);
  });
});
