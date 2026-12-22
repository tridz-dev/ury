import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import OrderServiceActions from './OrderServiceActions';

vi.mock('@ury/core', () => ({ call: { get: vi.fn(), post: vi.fn() } }));

const counter = {
  custom_service_mode: 'COUNTER',
  custom_ury_order_number: 'C-12',
  custom_mode_fields: JSON.stringify({ collection_code: '0427' }),
  restaurant_table: null,
};

describe('OrderServiceActions', () => {
  it('shows the mode badge and mounts Change mode, Collect and Attach member', async () => {
    render(<OrderServiceActions invoice="INV-1" editable load={vi.fn().mockResolvedValue(counter)} />);
    expect(await screen.findByTestId('mode-badge')).toHaveAttribute('data-mode', 'COUNTER');

    fireEvent.click(screen.getByText('Change mode'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText('Delivery')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByText('Cancel')[0]);

    fireEvent.click(screen.getByText('Collect'));
    expect(screen.getByRole('dialog', { name: 'Collect order' })).toBeInTheDocument();
    expect(screen.getByText(/#C-12/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Cancel'));

    fireEvent.click(screen.getByText('Attach member'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('hides Collect once collected and renders nothing without a mode', async () => {
    const collected = { ...counter, custom_mode_fields: { collection_code: '0427', fulfilment_state: 'collected' } };
    const { unmount } = render(<OrderServiceActions invoice="INV-1" editable={false} load={vi.fn().mockResolvedValue(collected)} />);
    expect(await screen.findByTestId('fulfilment-state')).toHaveTextContent('collected');
    expect(screen.queryByText('Collect')).not.toBeInTheDocument();
    expect(screen.queryByText('Change mode')).not.toBeInTheDocument();
    unmount();

    const load = vi.fn().mockResolvedValue({});
    const { container } = render(<OrderServiceActions invoice="INV-2" editable load={load} />);
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('INV-2'));
    expect(container).toBeEmptyDOMElement();
  });
});
