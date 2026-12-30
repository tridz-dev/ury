import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MenuCard from './MenuCard';
import RegisterDisplayPanel from './RegisterDisplayPanel';
import { DEFAULT_DISPLAY, DISH_VIEWS, useRegisterDisplayStore, viewFor } from '../lib/register-display';
import { usePOSStore } from '../store/pos-store';

vi.mock('../i18n', () => ({ t: (key: string) => key, tData: (key: string) => key }));

const store = () => useRegisterDisplayStore.getState();
const chosen = () => ({ dishes: store().dishes, size: store().size });

beforeEach(() => {
  localStorage.clear();
  useRegisterDisplayStore.setState({ user: '', ...DEFAULT_DISPLAY });
  usePOSStore.setState({
    posProfile: { name: 'Till', show_image: 1 },
    menuItems: [{ id: 'A', name: 'Biryani', image: '/a.jpg' }],
  } as never);
});

describe('register display', () => {
  it('is remembered for each user on this device, and one user does not change another', () => {
    act(() => store().load('a@example.com'));
    render(<RegisterDisplayPanel onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('radio', { name: 'display.list' }));
    fireEvent.click(screen.getByRole('radio', { name: 'display.compact' }));
    expect(chosen()).toEqual({ dishes: 'list', size: 'compact' });

    act(() => store().load('b@example.com'));
    expect(chosen()).toEqual(DEFAULT_DISPLAY);
    act(() => store().load('a@example.com'));
    expect(chosen()).toEqual({ dishes: 'list', size: 'compact' });
  });

  it('reset goes back to the default and forgets the choice', () => {
    act(() => store().load('a@example.com'));
    render(<RegisterDisplayPanel onClose={() => undefined} />);
    const reset = screen.getByRole('button', { name: 'display.reset' });
    expect(reset).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'display.large_pictures' }));
    fireEvent.click(reset);
    expect(chosen()).toEqual(DEFAULT_DISPLAY);
    expect(localStorage).toHaveLength(0);
  });

  it('ignores a saved value it does not know', () => {
    localStorage.setItem('ury_register_display:a@example.com', '{"dishes":"tiles","size":"compact"}');
    act(() => store().load('a@example.com'));
    expect(chosen()).toEqual({ dishes: 'small-pictures', size: 'compact' });
    localStorage.setItem('ury_register_display:c@example.com', 'not json');
    act(() => store().load('c@example.com'));
    expect(chosen()).toEqual(DEFAULT_DISPLAY);
  });

  it('offers picture views only where the menu has pictures', () => {
    usePOSStore.setState({ posProfile: { name: 'Till', show_image: 0 } } as never);
    render(<RegisterDisplayPanel onClose={() => undefined} />);
    expect(screen.queryByRole('radio', { name: 'display.large_pictures' })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'display.no_pictures' })).toBeChecked();
    expect(viewFor('list', false)).toBe('list');
  });
});

describe('a dish in each view', () => {
  it.each(DISH_VIEWS)('%s: name, price and count, and a picture only in the picture views', (view) => {
    const onClick = vi.fn();
    const { container } = render(
      <MenuCard id="A" item="A" name="Biryani" price={42} item_image="/a.jpg" availability={null} view={view} count={<b>3</b>} onClick={onClick} />,
    );
    const card = screen.getByRole('button', { name: 'Biryani' });
    expect(card).toHaveTextContent('42');
    expect(card).toHaveTextContent('3');
    expect(container.querySelectorAll('img')).toHaveLength(view.endsWith('-pictures') && view !== 'no-pictures' ? 1 : 0);
    fireEvent.click(card);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it.each(DISH_VIEWS)('%s: a sold-out dish says why and cannot be added', (view) => {
    render(
      <MenuCard id="A" item="A" name="Biryani" price={42} item_image={null} view={view}
        availability={{ sellable: false, available_qty: 0, reason_code: 'PLAN_EXHAUSTED' } as never} />,
    );
    const card = screen.getByRole('button', { name: 'Biryani' });
    expect(card).toBeDisabled();
    expect(card).not.toHaveTextContent('42');
  });
});
