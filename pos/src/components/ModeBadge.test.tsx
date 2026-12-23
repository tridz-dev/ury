import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ModeBadge from './ModeBadge';

describe('ModeBadge', () => {
  it('shows the mode label', () => {
    render(<ModeBadge mode="counter" />);
    expect(screen.getByTestId('mode-badge')).toHaveTextContent('Counter');
  });

  it('marks a changed order', () => {
    render(<ModeBadge mode="PICKUP" changed />);
    expect(screen.getByTestId('mode-badge')).toHaveTextContent('CHANGED');
  });

  it('renders nothing for an unknown mode', () => {
    const { container } = render(<ModeBadge mode={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
