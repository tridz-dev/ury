import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { call } from '@ury/core';
import OrderServiceActions, { fetchOrderServiceInfo } from './OrderServiceActions';

vi.mock('@ury/core', () => ({
  call: { get: vi.fn(), post: vi.fn() },
  parseFrappeError: (err: { message?: string }, fallback: string) => err?.message || fallback,
}));
vi.mock('../i18n', () => ({ t: (key: string) => key }));
vi.mock('@ury/ui', () => ({ Button: ({ variant: _variant, ...props }: any) => <button {...props} /> }));

const counter = {
  custom_service_mode: 'COUNTER',
  custom_ury_order_number: 'C-12',
  custom_mode_fields: JSON.stringify({ collection_code: '0427' }),
  restaurant_table: null,
};

describe('OrderServiceActions', () => {
  beforeEach(() => vi.stubGlobal('frappe', { boot: { ury_member_lookup: { identify: 'member_app.identify' } } }));
  afterEach(() => vi.unstubAllGlobals());

  it('hides Attach member when no app provides a member lookup', async () => {
    vi.stubGlobal('frappe', { boot: {} });
    render(<OrderServiceActions invoice="INV-1" editable load={vi.fn().mockResolvedValue(counter)} />);
    expect(await screen.findByText('orders.change_mode')).toBeInTheDocument();
    expect(screen.queryByText('orders.attach_member')).not.toBeInTheDocument();
  });

  it('shows the mode badge and mounts Change mode, Collect and Attach member', async () => {
    render(<OrderServiceActions invoice="INV-1" editable load={vi.fn().mockResolvedValue(counter)} />);
    expect(await screen.findByTestId('mode-badge')).toHaveAttribute('data-mode', 'COUNTER');

    fireEvent.click(screen.getByText('orders.change_mode'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText('Delivery')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByText('Cancel')[0]);

    fireEvent.click(screen.getByText('orders.collect'));
    expect(screen.getByRole('dialog', { name: 'Collect order' })).toBeInTheDocument();
    expect(screen.getByText(/#C-12/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Cancel'));

    fireEvent.click(screen.getByText('orders.attach_member'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('hides Collect once collected and renders nothing without a mode', async () => {
    const collected = { ...counter, custom_mode_fields: { collection_code: '0427', fulfilment_state: 'collected' } };
    const { unmount } = render(<OrderServiceActions invoice="INV-1" editable={false} load={vi.fn().mockResolvedValue(collected)} />);
    expect(await screen.findByTestId('fulfilment-state')).toHaveTextContent('collected');
    expect(screen.queryByText('orders.collect')).not.toBeInTheDocument();
    expect(screen.queryByText('orders.change_mode')).not.toBeInTheDocument();
    unmount();

    const load = vi.fn().mockResolvedValue({});
    const { container } = render(<OrderServiceActions invoice="INV-2" editable load={load} />);
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('INV-2'));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('send a held order to the kitchen', () => {
  const ACTION = 'release_held.action';
  const held = { ...counter, awaiting_payment: true };
  const dialogButton = () => screen.getAllByText(ACTION)[1];
  beforeEach(() => {
    vi.mocked(call.post).mockReset();
  });

  it('shows only for an open order that waits for payment', async () => {
    const { rerender } = render(<OrderServiceActions invoice="INV-1" editable load={vi.fn().mockResolvedValue(counter)} />);
    await screen.findByTestId('mode-badge');
    expect(screen.queryByText(ACTION)).not.toBeInTheDocument();
    rerender(<OrderServiceActions invoice="INV-2" editable={false} load={vi.fn().mockResolvedValue(held)} />);
    await screen.findByTestId('mode-badge');
    expect(screen.queryByText(ACTION)).not.toBeInTheDocument();
    // A held order is offered even when it carries no service mode.
    rerender(<OrderServiceActions invoice="INV-3" editable load={vi.fn().mockResolvedValue({ awaiting_payment: true })} />);
    expect(await screen.findByText(ACTION)).toBeInTheDocument();
  });

  it('asks first, sends once on a double press, then reloads the order', async () => {
    const load = vi.fn().mockResolvedValueOnce(held).mockResolvedValue(counter);
    let answer: (value: unknown) => void = () => undefined;
    vi.mocked(call.post).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    render(<OrderServiceActions invoice="INV-1" editable load={load} />);
    fireEvent.click(await screen.findByText(ACTION));
    expect(call.post).not.toHaveBeenCalled();
    expect(screen.getByText('release_held.not_a_payment')).toBeInTheDocument();

    const button = dialogButton();
    act(() => {
      button.click();
      button.click();
    });
    expect(call.post).toHaveBeenCalledTimes(1);
    expect(call.post).toHaveBeenCalledWith('ury.ury.api.fire_gate.mark_paid', { invoice: 'INV-1' });
    expect(screen.getByText('release_held.sending')).toBeDisabled();

    await act(async () => answer({ message: { fired: ['K1'] } }));
    await vi.waitFor(() => expect(screen.queryByText(ACTION)).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the dialog open with the error of the server', async () => {
    vi.mocked(call.post).mockRejectedValue(new Error('Not permitted'));
    render(<OrderServiceActions invoice="INV-1" editable load={vi.fn().mockResolvedValue(held)} />);
    fireEvent.click(await screen.findByText(ACTION));
    fireEvent.click(dialogButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Not permitted');
    expect(dialogButton()).toBeEnabled();
  });
});

describe('fetchOrderServiceInfo', () => {
  const answer = (invoice: object, tickets: unknown) =>
    vi.mocked(call.get).mockReset().mockImplementation((async (method: string) => {
      if (method === 'frappe.client.get_value') return { message: invoice };
      if (tickets instanceof Error) throw tickets;
      return { message: tickets };
    }) as never);

  it('looks for held tickets on guest orders only', async () => {
    answer({ custom_ordering_session: null }, [{ name: 'K1' }]);
    expect((await fetchOrderServiceInfo('INV-1')).awaiting_payment).toBeUndefined();
    expect(call.get).toHaveBeenCalledTimes(1);

    answer({ custom_ordering_session: 'S1' }, [{ name: 'K1' }]);
    expect((await fetchOrderServiceInfo('INV-1')).awaiting_payment).toBe(true);
    const args = vi.mocked(call.get).mock.calls[1][1] as { doctype: string; filters: string };
    expect(args.doctype).toBe('URY KOT');
    expect(JSON.parse(args.filters)).toEqual({ invoice: 'INV-1', docstatus: 1, order_status: 'Awaiting Payment' });

    answer({ custom_ordering_session: 'S1' }, []);
    expect((await fetchOrderServiceInfo('INV-1')).awaiting_payment).toBe(false);
    answer({ custom_ordering_session: 'S1' }, new Error('no permission'));
    expect((await fetchOrderServiceInfo('INV-1')).awaiting_payment).toBe(false);
  });
});
