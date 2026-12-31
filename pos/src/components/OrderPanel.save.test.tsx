import { useState } from 'react';
import { useTillAlerts } from '../store/till-alerts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import OrderPanel from './OrderPanel';
import { takeTurn } from '../lib/register-turn';
import { usePOSStore } from '../store/pos-store';
import { editedDelivery, newTakeAway } from '../test/order-bodies';

const h = vi.hoisted(() => ({
  syncOrder: vi.fn(),
  get: vi.fn(),
  roles: ['URY Cashier'] as string[],
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('../lib/order-api', async (original) => ({ ...(await original<object>()), syncOrder: h.syncOrder }));
vi.mock('../lib/kot-status-api', () => ({ getOrderKotStatus: vi.fn(() => Promise.resolve({ items: {} })) }));
vi.mock('../lib/cart-capacity', async (original) => ({
  ...(await original<object>()),
  useCartAvailability: () => ({ availabilityByItem: {} }),
}));
vi.mock('../store/root-store', () => ({
  useRootStore: (select: (state: unknown) => unknown) =>
    select({ user: { name: 'cashier@example.com', roles: h.roles } }),
}));
vi.mock('@ury/core', async (original) => ({ ...(await original<object>()), call: { get: h.get, post: vi.fn() } }));
vi.mock('@ury/ui', async (original) => ({ ...(await original<object>()), showToast: h.toast }));
vi.mock('./ProductDialog', () => ({ default: () => null }));
vi.mock('./OrderTypeSelect', () => ({ default: () => null }));
vi.mock('./CustomerSelect', () => ({ CustomerSelect: () => null }));
vi.mock('../i18n', () => ({ t: (key: string) => key, tData: (key: string) => key }));

const resetOrderState = vi.fn();
const restoreOrderForEdit = vi.fn();

const Where = () => {
  const location = useLocation();
  return <div data-testid="where">{JSON.stringify([location.pathname, location.state])}</div>;
};

const Register = () => {
  const [savedBill, setSavedBill] = useState<string | null>(null);
  return <OrderPanel savedBill={savedBill} onSavedBill={setSavedBill} />;
};

const open = (state: object) => {
  usePOSStore.setState({ ...(state as object), resetOrderState, restoreOrderForEdit, cartError: null });
  return render(
    <MemoryRouter initialEntries={['/register']}>
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="/orders/:invoice/pay" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
};

const sentBody = (call = 0) => {
  const { request_id, ...body } = h.syncOrder.mock.calls[call][0];
  expect(request_id).toEqual(expect.any(String));
  return JSON.parse(JSON.stringify(body));
};

beforeEach(() => {
  vi.clearAllMocks();
  h.roles = ['URY Cashier'];
  h.syncOrder.mockResolvedValue({ message: { name: 'INV-9' } });
});

describe('what is sent to the server', () => {
  it.each([
    ['Save and pay', 'cart.save_and_pay', newTakeAway],
    ['Save, pay later', 'cart.save_pay_later', newTakeAway],
    ['Save and pay, edited order', 'cart.save_and_pay', editedDelivery],
    ['Save, pay later, edited order', 'cart.save_pay_later', editedDelivery],
  ])('%s sends the same body as before the redesign', async (_name, button, fixture) => {
    open(fixture.state);
    fireEvent.click(screen.getByText(button));
    await waitFor(() => expect(h.syncOrder).toHaveBeenCalledTimes(1));
    expect(sentBody()).toStrictEqual(fixture.body);
  });

  it('sends one order for a press on each button before the first answer', async () => {
    let answer: (value: unknown) => void = () => undefined;
    h.syncOrder.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    open(newTakeAway.state);
    const pay = screen.getByText('cart.save_and_pay');
    const later = screen.getByText('cart.save_pay_later');
    act(() => {
      pay.click();
      later.click();
    });
    expect(h.syncOrder).toHaveBeenCalledTimes(1);
    await act(async () => answer({ message: { name: 'INV-9' } }));
  });
});

describe('after saving', () => {
  it('Save and pay opens the payment page of the saved bill', async () => {
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('cart.save_and_pay'));
    expect(await screen.findByTestId('where')).toHaveTextContent(
      JSON.stringify(['/orders/INV-9/pay', { from: '/register', notSentToKitchen: [] }]),
    );
    expect(resetOrderState).toHaveBeenCalled();
  });

  it('Save and pay hands the dishes no kitchen received to the payment page', async () => {
    h.syncOrder.mockResolvedValue({ message: { name: 'INV-9', items_not_sent_to_kitchen: ['Tea'] } });
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('cart.save_and_pay'));
    expect(await screen.findByTestId('where')).toHaveTextContent('"notSentToKitchen":["Tea"]');
    // The bell keeps it after the payment page is left.
    expect(useTillAlerts.getState().alerts).toHaveLength(1);
  });

  it('Save, pay later stays, and the empty cart offers the bill until the next order starts', async () => {
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('cart.save_pay_later'));
    await waitFor(() => expect(resetOrderState).toHaveBeenCalled());
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();

    const lines = usePOSStore.getState().activeOrders;
    act(() => usePOSStore.setState({ activeOrders: [] }));
    expect(screen.getByText('cart.pay_now')).toBeInTheDocument();
    act(() => usePOSStore.setState({ activeOrders: lines }));
    act(() => usePOSStore.setState({ activeOrders: [] }));
    expect(screen.queryByText('cart.pay_now')).not.toBeInTheDocument();
  });

  it('the offer opens the payment page', async () => {
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('cart.save_pay_later'));
    await waitFor(() => expect(resetOrderState).toHaveBeenCalled());
    act(() => usePOSStore.setState({ activeOrders: [] }));
    fireEvent.click(screen.getByText('cart.pay_now'));
    expect(await screen.findByTestId('where')).toHaveTextContent('/orders/INV-9/pay');
  });

  it('keeps the cart when the server refuses', async () => {
    h.syncOrder.mockResolvedValue({ message: { status: 'Failure' } });
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('cart.save_and_pay'));
    expect(await screen.findByRole('alert')).toHaveTextContent('errors.order_sync_failed');
    expect(resetOrderState).not.toHaveBeenCalled();
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
    expect(screen.queryByText('cart.reload_order')).not.toBeInTheDocument();
  });

  it('a send resent with an override reason goes on to payment too', async () => {
    h.syncOrder
      .mockRejectedValueOnce({
        httpStatus: 417,
        exception: 'ValidationError',
        error_payload: { code: 'SM_MODE_DISABLED', can_override: true },
      })
      .mockResolvedValueOnce({ message: { name: 'INV-9' } });
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('cart.save_and_pay'));
    const reason = await screen.findByLabelText('service_mode_refusal.reason_label');
    await act(async () => undefined);
    fireEvent.change(reason, { target: { value: 'VIP' } });
    fireEvent.click(screen.getByText('service_mode_refusal.override_send'));
    expect(await screen.findByTestId('where')).toHaveTextContent('/orders/INV-9/pay');
    expect(sentBody(1)).toStrictEqual({ ...newTakeAway.body, mode_override_reason: 'VIP' });
  });
});

describe('who sees which button', () => {
  const buttons = () =>
    ['cart.save_and_pay', 'cart.save_pay_later', 'cart.send_to_kitchen'].filter((key) => screen.queryByText(key));

  it('a user without a billing role sees no pay button', () => {
    h.roles = ['URY Captain'];
    open(newTakeAway.state);
    expect(buttons()).toEqual(['cart.send_to_kitchen']);
  });

  it('a profile that names no billing role limits nobody', () => {
    h.roles = ['URY Captain'];
    open({ ...newTakeAway.state, posProfile: { ...newTakeAway.state.posProfile, role_allowed_for_billing: [] } });
    expect(buttons()).toEqual(['cart.save_and_pay', 'cart.save_pay_later']);
  });

  it('a System Manager may take payment', () => {
    h.roles = ['System Manager'];
    open(newTakeAway.state);
    expect(buttons()).toEqual(['cart.save_and_pay', 'cart.save_pay_later']);
  });

  it('an aggregator order is only sent', () => {
    open({ ...newTakeAway.state, selectedOrderType: 'Aggregators', selectedAggregator: { customer: 'Talabat' } });
    expect(buttons()).toEqual(['cart.send_to_kitchen']);
  });

  it('dine-in sends first, and can also save and pay', () => {
    open({ ...newTakeAway.state, selectedOrderType: 'Dine In', selectedTable: 'T1' });
    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.indexOf('cart.send_to_kitchen')).toBeLessThan(labels.indexOf('cart.save_and_pay'));
    expect(screen.getByText('cart.pax')).toBeInTheDocument();
  });

  it('asks for a guest count on dine-in only', () => {
    open(newTakeAway.state);
    expect(screen.queryByText('cart.pax')).not.toBeInTheDocument();
  });
});

describe('an order changed elsewhere', () => {
  const reload = async () => {
    const invoice = { name: 'INV-7', order_type: 'Delivery' };
    h.get.mockResolvedValue({ message: invoice });
    const button = await screen.findByText('cart.reload_order');
    // Reloading is the only thing on offer, and it is said once.
    expect(screen.queryByText('cart.save_and_pay')).not.toBeInTheDocument();
    expect(h.toast.error).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(restoreOrderForEdit).toHaveBeenCalledWith(invoice));
    expect(h.get).toHaveBeenCalledWith('frappe.client.get', { doctype: 'POS Invoice', name: 'INV-7' });
    expect(screen.queryByText('cart.reload_order')).not.toBeInTheDocument();
    expect(screen.getByText('cart.save_and_pay')).toBeInTheDocument();
  };

  it('does not put the reloaded order over one opened since', async () => {
    h.syncOrder.mockResolvedValue({ message: { status: 'Failure' } });
    open(editedDelivery.state);
    fireEvent.click(screen.getByText('cart.save_and_pay'));
    let arrive: (value: unknown) => void = () => undefined;
    h.get.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    fireEvent.click(await screen.findByText('cart.reload_order'));
    takeTurn();
    await act(async () => arrive({ message: { name: 'INV-7' } }));
    expect(restoreOrderForEdit).not.toHaveBeenCalled();
  });

  it('offers Reload order when the save is out of date', async () => {
    h.syncOrder.mockResolvedValue({ message: { status: 'Failure' } });
    open(editedDelivery.state);
    fireEvent.click(screen.getByText('cart.save_and_pay'));
    await reload();
  });

  it('offers Reload order when the server says the order needs a reload', async () => {
    h.syncOrder.mockRejectedValue({
      httpStatus: 417,
      _server_messages: JSON.stringify([JSON.stringify({ title: 'Order Needs Reload', message: 'Changed' })]),
    });
    open(editedDelivery.state);
    fireEvent.click(screen.getByText('cart.save_and_pay'));
    await reload();
  });
});

describe('the cart itself', () => {
  it('Clear cart can be undone', () => {
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('cart.clear_cart'));
    expect(screen.queryAllByTestId('cart-line')).toHaveLength(0);
    fireEvent.click(screen.getByText('common.undo'));
    expect(screen.getAllByTestId('cart-line')).toHaveLength(2);
  });

  it('shows a refused quantity in the cart', () => {
    open(newTakeAway.state);
    act(() => {
      void usePOSStore.getState().updateQuantity('u1', 120);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('cart.quantity_range');
    expect(usePOSStore.getState().error).toBeNull();
    fireEvent.click(screen.getByLabelText('common.dismiss'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('tapping a line opens its controls, one line at a time', () => {
    open(newTakeAway.state);
    const [first, second] = screen.getAllByTestId('cart-line');
    expect(screen.queryByText('cart.options')).not.toBeInTheDocument();
    fireEvent.click(within(first).getAllByRole('button')[0]);
    expect(within(first).getByText('cart.options')).toBeInTheDocument();
    fireEvent.click(within(second).getAllByRole('button')[0]);
    expect(screen.getAllByText('cart.options')).toHaveLength(1);
    fireEvent.click(within(second).getByText('common.remove'));
    expect(screen.getAllByTestId('cart-line')).toHaveLength(1);
  });

  it('Options on a line edits that line', () => {
    open(newTakeAway.state);
    fireEvent.click(screen.getByText('Chicken Biryani'));
    fireEvent.click(screen.getByText('cart.options'));
    expect(usePOSStore.getState().selectedItem?.item).toBe('BIRYANI');
  });
});
