import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import POS from './POS';
import { useRootStore } from '../store/root-store';
import { usePOSStore } from '../store/pos-store';

/** The register with the real store, menu and cart; only the server is mocked. */
const h = vi.hoisted(() => ({ cardRenders: 0 }));

vi.mock('../components/MenuCard', async (original) => {
  const { default: MenuCard } = await original<typeof import('../components/MenuCard')>();
  return {
    default: (props: Parameters<typeof MenuCard>[0]) => {
      h.cardRenders += 1;
      return <MenuCard {...props} />;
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
    selectedCategory: '',
    quickFilter: 'all',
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

  it('shows on the tile how many are in the cart', async () => {
    open();
    fireEvent.click(card('Biryani'));
    fireEvent.click(card('Biryani'));
    await act(async () => undefined);
    expect(within(card('Biryani')).getByTestId('tile-count')).toHaveTextContent('2');
    expect(within(card('Karahi')).queryByTestId('tile-count')).not.toBeInTheDocument();
  });

  it('opens the line of the dish just added, and only that one', async () => {
    open();
    fireEvent.click(card('Biryani'));
    await act(async () => undefined);
    fireEvent.click(card('Karahi'));
    await act(async () => undefined);
    const lines = screen.getAllByTestId('cart-line').map((line) => within(line).getAllByRole('button')[0]);
    expect(lines.map((line) => line.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
  });

  it('the options of a dish open without adding it', async () => {
    open();
    fireEvent.keyDown(card('Biryani'), { key: 'Enter', shiftKey: true });
    await act(async () => undefined);
    expect(screen.getByText('options dialog')).toBeInTheDocument();
    expect(quantity()).toBe(0);
  });
});

describe('the one category list', () => {
  const list = () => within(screen.getByRole('navigation', { name: 'pos_sidebar.categories' }));
  const names = () => list().getAllByRole('button').map((button) => button.querySelector('[data-label]')?.textContent);
  const pressed = () =>
    list().queryAllByRole('button', { pressed: true }).map((button) => button.querySelector('[data-label]')?.textContent);
  const tabs = () => within(screen.getByRole('group', { name: 'menu.filter' }));

  it('has special dishes as a tab above the dishes, and one choice at a time', () => {
    usePOSStore.setState({ menuItems: [dish('A', 'Biryani'), { ...dish('B', 'Karahi'), special_dish: 1 }] });
    open();
    expect(pressed()).toEqual(['pos_sidebar.all_items']);
    fireEvent.click(list().getByRole('button', { name: /Main/ }));
    expect(pressed()).toEqual(['Main']);
    fireEvent.click(tabs().getByRole('button', { name: 'menu.special_items' }));
    expect(pressed()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Biryani' })).not.toBeInTheDocument();
    expect(card('Karahi')).toBeInTheDocument();
    fireEvent.click(tabs().getByRole('button', { name: 'menu.all_dishes' }));
    expect(card('Biryani')).toBeInTheDocument();
  });

  it('has no tabs without a special dish, and leaves out categories that have no dish', () => {
    usePOSStore.setState({ categories: [{ name: 'Main', label: 'Main' }, { name: 'Soup', label: 'Soup' }] });
    open();
    expect(names()).toEqual(['pos_sidebar.all_items', 'Main']);
    expect(screen.queryByRole('group', { name: 'menu.filter' })).not.toBeInTheDocument();
  });
});

describe('under 1024px', () => {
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

describe('display', () => {
  it('draws no picture for a user who turned them off, not even at first', () => {
    localStorage.setItem('ury_register_display:x', '{"dishes":"no-pictures"}');
    useRootStore.setState({ user: { name: 'x' } } as never);
    usePOSStore.setState({ menuItems: [{ ...dish('A', 'Biryani'), image: '/a.jpg' }], posProfile: { name: 'Till', show_image: 1 } } as never);
    const created = vi.spyOn(document, 'createElement');
    try {
      open();
      expect(card('Biryani')).toBeInTheDocument();
      expect(created.mock.calls.filter(([tag]) => tag === 'img')).toHaveLength(0);
    } finally {
      created.mockRestore();
      localStorage.clear();
    }
  });
});
