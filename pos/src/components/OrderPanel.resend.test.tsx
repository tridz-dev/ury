import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OrderPanel from './OrderPanel';
import UnconfirmedSend from './UnconfirmedSend';
import { loadPendingSend, storePendingSend } from '../lib/pending-send';
import { usePOSStore } from '../store/pos-store';
import { newTakeAway } from '../test/order-bodies';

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

let go: ReturnType<typeof useNavigate>;
const Go = () => {
  go = useNavigate();
  return null;
};

const Where = () => {
  const location = useLocation();
  return <div data-testid="where">{JSON.stringify([location.pathname, location.state])}</div>;
};

const Register = () => {
  const [savedBill, setSavedBill] = useState<string | null>(null);
  return <OrderPanel savedBill={savedBill} onSavedBill={setSavedBill} />;
};

const open = (state: object) => {
  usePOSStore.setState({ pendingSend: null, ...(state as object), resetOrderState, restoreOrderForEdit, cartError: null });
  return render(
    <MemoryRouter initialEntries={['/register']}>
      <UnconfirmedSend />
      <Go />
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="/orders/:invoice/pay" element={<Where />} />
        <Route path="/orders" element={null} />
        <Route path="/order" element={null} />
        <Route path="/order/table/:table" element={null} />
      </Routes>
    </MemoryRouter>,
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  h.roles = ['URY Cashier'];
  h.syncOrder.mockResolvedValue({ message: { name: 'INV-9' } });
});

const lost = { httpStatus: 0, message: 'Network Error' };
const busy = {
  httpStatus: 417,
  _server_messages: JSON.stringify([
    JSON.stringify({ title: 'Order Busy', message: 'Another update for this order is still in progress.' }),
  ]),
};
const requests = () => h.syncOrder.mock.calls.map(([body]) => body);
const send = () => fireEvent.click(screen.getByText('cart.save_and_pay'));
const checkAgain = async () => {
  fireEvent.click(await screen.findByText('unconfirmed_send.check_again'));
  await act(async () => undefined);
};

describe('a send with no answer yet', () => {
  beforeEach(() => {
    localStorage.clear();
    usePOSStore.setState({ pendingSend: null });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.useRealTimers());

  it('asks about the identical request until the answer is clear, also after "still in progress"', async () => {
    h.syncOrder.mockRejectedValueOnce(lost).mockRejectedValueOnce(busy).mockResolvedValue({ message: { name: 'INV-9' } });
    open(newTakeAway.state);
    send();
    await checkAgain();
    // "Still in progress" settles nothing: the same notice, the same dishes, and nothing else to send.
    expect(screen.getByRole('alert')).toHaveTextContent('unconfirmed_send.title');
    expect(screen.getByText('cart.save_and_pay').closest('button')).toBeDisabled();
    expect(await usePOSStore.getState().addToOrder({ id: 'X', quantity: 1 } as never)).toBe(false);
    expect(resetOrderState).not.toHaveBeenCalled();
    await checkAgain();

    expect(requests()).toHaveLength(3);
    expect(requests()[1]).toEqual(requests()[0]);
    expect(requests()[2]).toEqual(requests()[0]);
    expect(resetOrderState).toHaveBeenCalled();
    expect(await screen.findByTestId('where')).toHaveTextContent('/orders/INV-9/pay');
    expect(screen.queryByText('unconfirmed_send.title')).not.toBeInTheDocument();
    expect(loadPendingSend()).toBeNull();
  });

  it('gives a send 45 seconds, then asks again with the same request and ignores a late answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let late: (value: unknown) => void = () => undefined;
    h.syncOrder
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockReturnValueOnce(new Promise(() => undefined));
    open(newTakeAway.state);
    send();
    await act(() => vi.advanceTimersByTimeAsync(44_000));
    expect(screen.queryByText('unconfirmed_send.check_again')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    fireEvent.click(screen.getByText('unconfirmed_send.check_again'));
    expect(requests()[1]).toEqual(requests()[0]);

    await act(async () => late({ message: { name: 'INV-9' } }));
    expect(resetOrderState).not.toHaveBeenCalled();
    // A repeat that hangs ends the same way.
    await act(() => vi.advanceTimersByTimeAsync(46_000));
    expect(screen.getByText('unconfirmed_send.check_again').closest('button')).toBeEnabled();
  });

  it('unlocks on a clear refusal and keeps the dishes, and the next send is a new one', async () => {
    h.syncOrder
      .mockRejectedValueOnce({ httpStatus: 417, _server_messages: JSON.stringify([JSON.stringify({ message: 'Table is taken' })]) })
      .mockResolvedValue({ message: { name: 'INV-9' } });
    open(newTakeAway.state);
    const lines = usePOSStore.getState().activeOrders;
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('Table is taken');
    expect(usePOSStore.getState().activeOrders).toEqual(lines);
    send();
    await waitFor(() => expect(requests()).toHaveLength(2));
    expect(requests()[1].request_id).not.toBe(requests()[0].request_id);
  });

  it('puts the dishes back after a reload when the server answers that it did not take them', async () => {
    h.syncOrder.mockRejectedValueOnce(lost).mockResolvedValue({ message: { status: 'Failure' } });
    open(newTakeAway.state);
    send();
    await screen.findByText('unconfirmed_send.check_again');
    // The page is loaded again: the register is empty and only what was stored is left.
    const kept = loadPendingSend()!;
    expect(kept.request).toEqual(requests()[0]);
    act(() => usePOSStore.setState({ pendingSend: kept, activeOrders: [] }));
    expect(screen.getByRole('alert')).toHaveTextContent(kept.request.items[0].item_name);

    await checkAgain();
    expect(requests()[1]).toEqual(requests()[0]);
    expect(usePOSStore.getState().activeOrders.map((line) => line.id)).toEqual(kept.request.items.map((item) => item.item));
    expect(loadPendingSend()).toBeNull();
  });

  it('after four minutes looks in Orders first, and after twelve hours does not send again', async () => {
    h.syncOrder.mockRejectedValue(lost);
    open(newTakeAway.state);
    send();
    await screen.findByText('unconfirmed_send.check_again');
    const kept = usePOSStore.getState().pendingSend!;

    act(() => usePOSStore.setState({ pendingSend: { ...kept, at: Date.now() - 5 * 60_000 } }));
    expect(screen.queryByText('unconfirmed_send.check_again')).not.toBeInTheDocument();
    expect(screen.queryByText('unconfirmed_send.send_again')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('unconfirmed_send.open_orders'));
    expect(screen.getByText('unconfirmed_send.send_again')).toBeInTheDocument();

    act(() => usePOSStore.setState({ pendingSend: { ...kept, at: Date.now() - 13 * 3_600_000 } }));
    expect(screen.queryByText('unconfirmed_send.send_again')).not.toBeInTheDocument();
    expect(requests()).toHaveLength(1);
    fireEvent.click(screen.getByText('unconfirmed_send.leave'));
    expect(screen.queryByText('unconfirmed_send.title')).not.toBeInTheDocument();
    expect(loadPendingSend()).toBeNull();
  });

  it('keeps the table and each dish apart from the direction of the page', async () => {
    h.syncOrder.mockRejectedValueOnce(lost);
    open({ ...newTakeAway.state, selectedOrderType: 'Dine In', selectedTable: 'T5' });
    fireEvent.click(screen.getByText('cart.send_to_kitchen'));
    const parts = [...(await screen.findByRole('alert')).querySelectorAll('bdi')].map((part) => part.textContent);
    expect(parts).toEqual(['pos_ui.table T5:', 'T5', '2 × Chicken Biryani', 'Chicken Biryani', '1 × Tea', 'Tea']);
  });

  it('does not let another user repeat the send', async () => {
    h.syncOrder.mockRejectedValueOnce(lost);
    open(newTakeAway.state);
    send();
    await screen.findByText('unconfirmed_send.check_again');
    const kept = usePOSStore.getState().pendingSend!;
    act(() => usePOSStore.setState({ pendingSend: { ...kept, user: 'other@example.com' } }));
    expect(screen.queryByText('unconfirmed_send.check_again')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('unconfirmed_send.open_orders'));
    expect(screen.queryByText('unconfirmed_send.send_again')).not.toBeInTheDocument();
    expect(screen.getByText('unconfirmed_send.stop_help')).toBeInTheDocument();
    expect(requests()).toHaveLength(1);
  });

  it('loads the kept send when the till starts, without the name and phone of the customer', async () => {
    h.syncOrder.mockRejectedValueOnce(lost);
    const invoice = { name: 'INV-1', order_type: 'Dine In', restaurant_table: 'T1', customer_name: 'Aisha Khan', mobile_number: '0500000000' };
    open({
      ...newTakeAway.state,
      selectedCustomer: { id: 'CUST-1', name: 'Aisha Khan', phone: '0500000000' },
      tableOrder: { message: invoice },
    });
    send();
    await screen.findByText('unconfirmed_send.check_again');
    const stored = localStorage.getItem('ury-pos:unconfirmed-send');
    expect(stored).toContain('CUST-1');
    expect(stored).not.toMatch(/Aisha|0500000000/);
    // Until the page is loaded again the register can still be put back in full.
    expect(usePOSStore.getState().pendingSend!.cart.selectedCustomer).toMatchObject({ name: 'Aisha Khan' });

    vi.resetModules();
    const fresh = await import('../store/pos-store');
    expect(fresh.usePOSStore.getState().pendingSend).toMatchObject({
      unclear: true,
      request: { request_id: requests()[0].request_id },
    });
    expect(fresh.usePOSStore.getState().isOrderInteractionDisabled()).toBe(true);
  });

  it('leaves nothing in storage after twelve hours, also when the page stays open', async () => {
    h.syncOrder.mockRejectedValue(lost);
    open(newTakeAway.state);
    send();
    await screen.findByText('unconfirmed_send.check_again');
    const old = { ...usePOSStore.getState().pendingSend!, at: Date.now() - 13 * 3_600_000 };
    act(() => usePOSStore.getState().setPendingSend(old));
    expect(localStorage).toHaveLength(0);
    expect(screen.getByText('unconfirmed_send.stop_help')).toBeInTheDocument();

    storePendingSend(old);
    expect(loadPendingSend()).toBeNull();
    expect(localStorage).toHaveLength(0);
  });

  it('does not store a send again that a sign-out removed while it was on its way', async () => {
    let fail: (error: unknown) => void = () => undefined;
    h.syncOrder.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    open(newTakeAway.state);
    send();
    act(() => usePOSStore.getState().setPendingSend(null));
    await act(async () => fail(lost));
    expect(loadPendingSend()).toBeNull();
    expect(usePOSStore.getState().pendingSend).toBeNull();
  });

  describe('refused after the cashier has moved on', () => {
    const taken = { httpStatus: 417, _server_messages: JSON.stringify([JSON.stringify({ message: 'Table is taken' })]) };
    const other = {
      activeOrders: [{ uniqueId: 'o1', id: 'DAL', item: 'DAL', name: 'Dal', price: 9, quantity: 3 }],
      selectedOrderType: 'Dine In',
      selectedTable: 'T2',
      orderId: 'INV-2',
      isUpdatingOrder: true,
    };
    const ids = () => usePOSStore.getState().activeOrders.map((line) => line.id);
    let refuse: (error: unknown) => void;
    const sendAndHold = (state: object = newTakeAway.state) => {
      h.syncOrder.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
      open(state);
      send();
    };

    it.each([
      ['another order', other],
      ['the same dishes at another table', { selectedTable: 'T2' }],
      ['an order that is still loading', { orderLoading: true }],
    ])('keeps the dishes and the reason, and leaves %s alone', async (_, state) => {
      sendAndHold();
      act(() => usePOSStore.setState(state as never));
      const before = usePOSStore.getState().activeOrders;
      await act(async () => refuse(taken));

      const notice = screen.getByRole('alert');
      expect(notice).toHaveTextContent('unconfirmed_send.refused_title');
      expect(notice).toHaveTextContent('Table is taken');
      expect(notice).toHaveTextContent('Chicken Biryani');
      expect(usePOSStore.getState().activeOrders).toBe(before);

      act(() => usePOSStore.setState({ orderLoading: false }));
      fireEvent.click(screen.getByText('unconfirmed_send.put_back'));
      await act(async () => undefined);
      expect(ids()).toEqual(['BIRYANI', 'TEA']);
      expect(usePOSStore.getState()).toMatchObject({ selectedTable: null, orderId: null, selectedOrderType: 'Take Away' });
      expect(screen.queryByText('unconfirmed_send.refused_title')).not.toBeInTheDocument();
      expect(loadPendingSend()).toBeNull();
    });

    it('keeps them over a reload, and drops them only when asked', async () => {
      sendAndHold();
      act(() => usePOSStore.setState(other as never));
      await act(async () => refuse(taken));
      expect(loadPendingSend()).toMatchObject({ refused: true, detail: 'Table is taken' });
      fireEvent.click(screen.getByText('unconfirmed_send.discard'));
      expect(loadPendingSend()).toBeNull();
      expect(ids()).toEqual(['DAL']);
    });

    it('keeps them in the notice when the cashier only left the register, so the next table cannot take them', async () => {
      sendAndHold();
      act(() => go('/orders'));
      await act(async () => refuse(taken));
      expect(screen.getByRole('alert')).toHaveTextContent('Table is taken');
      // What a tap on another table does.
      act(() => usePOSStore.getState().setSelectedOrderType('Dine In'));
      expect(ids()).toEqual([]);
      fireEvent.click(screen.getByText('unconfirmed_send.put_back'));
      await act(async () => undefined);
      expect(ids()).toEqual(['BIRYANI', 'TEA']);
    });

    it('keeps them in the notice when the cart drawer is closed', async () => {
      sendAndHold();
      screen.getByLabelText('cart.view_order').style.display = 'none';
      await act(async () => refuse(taken));
      expect(screen.getByRole('alert')).toHaveTextContent('Table is taken');
    });

    it.each([
      ['order note', { orderComment: 'old note' }],
      ['guest count', { noOfPax: 4 }],
      ['customer', { selectedCustomer: { id: 'CUST-2', name: 'Other', phone: '' } }],
      ['dish note', { activeOrders: newTakeAway.state.activeOrders.map((line) => ({ ...line, comment: '' })) }],
      ['dish option', { activeOrders: newTakeAway.state.activeOrders.map((line) => ({ ...line, selectedVariant: undefined })) }],
    ])('does not take a saved copy with another %s for the order that was sent', async (_, changed) => {
      sendAndHold();
      act(() => usePOSStore.setState(changed as never));
      await act(async () => refuse(taken));
      fireEvent.click(screen.getByText('unconfirmed_send.put_back'));
      await act(async () => undefined);
      const { orderComment, noOfPax, selectedCustomer, activeOrders } = usePOSStore.getState();
      expect({ orderComment, noOfPax, selectedCustomer }).toEqual({
        orderComment: 'Ring the bell',
        noOfPax: 1,
        selectedCustomer: newTakeAway.state.selectedCustomer,
      });
      expect(activeOrders).toEqual(newTakeAway.state.activeOrders);
    });

    it('a send that is saved then does not empty the order opened since, nor leave for the payment page', async () => {
      let save: (value: unknown) => void = () => undefined;
      h.syncOrder.mockReturnValueOnce(new Promise((resolve) => (save = resolve)));
      open(newTakeAway.state);
      send();
      act(() => usePOSStore.getState().setSelectedOrderType('Dine In'));
      await act(async () => save({ message: { name: 'INV-9' } }));
      expect(resetOrderState).not.toHaveBeenCalled();
      expect(screen.queryByTestId('where')).not.toBeInTheDocument();
      expect(h.toast.success).toHaveBeenCalled();
    });

    it('a repeat that is refused does not replace another order either', async () => {
      h.syncOrder.mockRejectedValueOnce(lost).mockResolvedValue({ message: { status: 'Failure' } });
      open(newTakeAway.state);
      send();
      await screen.findByText('unconfirmed_send.check_again');
      act(() => usePOSStore.setState(other as never));
      await checkAgain();
      expect(ids()).toEqual(['DAL']);
      expect(screen.getByText('unconfirmed_send.put_back')).toBeInTheDocument();
    });

    it.each([['the notice', null], ['the tables page', '/order/table/T 1']])(
      'sends a captain to the table first, from %s, and puts the dishes back once it has loaded', async (_, link) => {
      sendAndHold({ ...newTakeAway.state, selectedOrderType: 'Dine In', selectedTable: 'T 1' });
      act(() => {
        go('/order');
        usePOSStore.setState({ activeOrders: [] });
      });
      await act(async () => refuse(taken));
      act(() => usePOSStore.setState({ selectedTable: null }));
      if (link) act(() => go(link));
      else fireEvent.click(screen.getByText('unconfirmed_send.open_table'));
      const button = () => screen.getByText('unconfirmed_send.put_back').closest('button');
      expect(button()).toBeDisabled();
      act(() => usePOSStore.setState({ selectedTable: 'T 1' }));
      fireEvent.click(button()!);
      await act(async () => undefined);
      expect(ids()).toEqual(['BIRYANI', 'TEA']);
    });
  });
});
