import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OrderPanel from './OrderPanel';
import UnconfirmedSend from './UnconfirmedSend';
import { loadPendingSend } from '../lib/pending-send';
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
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="/orders/:invoice/pay" element={<Where />} />
        <Route path="/orders" element={null} />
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
});
