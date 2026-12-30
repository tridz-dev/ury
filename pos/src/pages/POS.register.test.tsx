import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import POS from './POS';
import { usePOSStore } from '../store/pos-store';

/** The register with the real store, menu and cart; only the server is mocked. */
const h = vi.hoisted(() => ({ cardRenders: 0 }));

vi.mock('@ury/ui', async (original) => {
  const ui = await original<typeof import('@ury/ui')>();
  return {
    ...ui,
    MenuItemCard: (props: Parameters<typeof ui.MenuItemCard>[0]) => {
      h.cardRenders += 1;
      return <ui.MenuItemCard {...props} />;
    },
  };
});
vi.mock('../lib/availability-api', async (original) => ({
  ...(await original<object>()),
  getItemAvailability: vi.fn(async () => ({ sellable: true, available_qty: null })),
}));
vi.mock('../lib/cart-capacity', async (original) => ({
  ...(await original<object>()),
  useCartAvailability: () => ({ availabilityByItem: {} }),
}));
vi.mock('../components/CustomerSelect', () => ({ CustomerSelect: () => null }));
vi.mock('../components/ProductDialog', () => ({ default: () => <div>options dialog</div> }));
vi.mock('../i18n', () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${Object.values(params).join(' ')}` : key,
  tData: (key: string) => key,
}));

const dish = (id: string, name: string) => ({
  id, item: id, item_name: name, name, price: 45, image: null, course: 'Main', description: '', special_dish: 0 as const,
});

beforeEach(() => {
  h.cardRenders = 0;
  usePOSStore.setState({
    menuItems: [dish('A', 'Biryani'), dish('B', 'Karahi'), dish('C', 'Naan')],
    categories: [{ name: 'Main', label: 'Main' }],
    activeOrders: [],
    fetchMenuItems: vi.fn(async () => undefined),
    isInitializing: false,
    loading: false,
    menuLoading: false,
    error: null,
    cartError: null,
    selectedOrderType: 'Take Away',
    posProfile: { name: 'Till 1', branch: 'Main', company: 'Co' } as never,
  });
});

const open = () => render(<POS />, { wrapper: MemoryRouter });
const card = (name: string) => screen.getByRole('button', { name });
const quantity = () => usePOSStore.getState().activeOrders.reduce((sum, line) => sum + line.quantity, 0);

describe('adding dishes', () => {
  // The old register waited 250ms for a second tap. No timer may stand between a tap and the cart;
  // the time itself (under 100ms) is measured in a browser, not here.
  it('shows the first tap in the cart without waiting for a timer', async () => {
    open();
    await act(async () => undefined);
    vi.useFakeTimers();
    try {
      fireEvent.click(card('Biryani'));
      await act(async () => undefined);
      expect(screen.getByTestId('cart-line')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('two quick taps add two', async () => {
    open();
    fireEvent.click(card('Biryani'));
    fireEvent.click(card('Biryani'));
    await act(async () => undefined);
    expect(quantity()).toBe(2);
    expect(screen.queryByText('options dialog')).not.toBeInTheDocument();
  });

  it('a tap does not redraw the menu', async () => {
    open();
    await act(async () => undefined);
    const before = h.cardRenders;
    fireEvent.click(card('Biryani'));
    await screen.findByTestId('cart-line');
    fireEvent.click(card('Karahi'));
    await act(async () => undefined);
    expect(quantity()).toBe(2);
    expect(h.cardRenders).toBe(before);
  });

  it('the options button opens notes and add-ons without adding the dish', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'cart.item_options: Biryani' }));
    await act(async () => undefined);
    expect(screen.getByText('options dialog')).toBeInTheDocument();
    expect(quantity()).toBe(0);
  });
});

describe('under 1024px', () => {
  it('has the categories as a row of chips', () => {
    open();
    const rows = screen.getAllByRole('navigation', { name: 'pos_sidebar.categories' });
    expect(rows).toHaveLength(1);
    fireEvent.click(within(rows[0]).getByRole('button', { name: /Main/ }));
    expect(usePOSStore.getState().selectedCategory).toBe('Main');
    usePOSStore.setState({ selectedCategory: '' });
  });

  it('counts the cart on a bar that opens and closes the drawer', async () => {
    open();
    const drawer = screen.getByRole('complementary', { name: 'cart.view_order' });
    expect(drawer).toHaveClass('hidden');
    fireEvent.click(card('Biryani'));
    fireEvent.click(card('Biryani'));
    await act(async () => undefined);
    const bar = screen.getByTestId('cart-bar');
    expect(bar).toHaveTextContent('common.items_total common.item_count_other 2');

    fireEvent.click(bar);
    expect(drawer).not.toHaveClass('hidden');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(drawer).toHaveClass('hidden');
  });
});
