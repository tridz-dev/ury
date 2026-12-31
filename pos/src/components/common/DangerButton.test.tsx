import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import DangerButton from './DangerButton';

const sources = import.meta.glob('../../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

describe('danger beside a red brand colour', () => {
  it('has an icon and is never a solid button', () => {
    render(<DangerButton>Cancel order</DangerButton>);
    const button = screen.getByRole('button', { name: 'Cancel order' });
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button).toHaveClass('bg-destructive-tint');
    expect(button).not.toHaveClass('text-white');
  });

  it('is what the till uses: no solid red Button is left', () => {
    const solid = Object.entries(sources)
      .filter(([file]) => !file.includes('.test.'))
      .filter(([, code]) => /<Button\b[^>]*variant="(danger|destructive)"|confirmVariant="danger"/.test(code))
      .map(([file]) => file);
    expect(solid).toEqual([]);
  });
});
