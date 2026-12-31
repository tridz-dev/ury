import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getItemAvailabilityMock = vi.fn();

vi.mock('../lib/availability-api', async () => {
  const actual = await vi.importActual<typeof import('../lib/availability-api')>('../lib/availability-api');
  return {
    ...actual,
    getItemAvailability: (...args: any[]) => getItemAvailabilityMock(...args),
  };
});

vi.mock('@ury/core', () => ({
  formatCurrency: (amount: number) => `Rs. ${amount}`,
}));

import MenuCard from './MenuCard';

const baseProps = {
  id: '1',
  name: 'Chicken Biryani',
  price: 250,
  item_image: null,
  course: 'Main Course',
  item: 'ITEM-BIRYANI',
  branch: 'Kozhikode',
  company: 'URY',
};

describe('MenuCard availability gating', () => {
  beforeEach(() => {
    getItemAvailabilityMock.mockReset();
  });

  it.each([
    [null, null],
    [5, null],
    [4, /qty_left|4 left/i],
  ])('shows stock only when it is low (quantity %s)', async (available_qty, shown) => {
    getItemAvailabilityMock.mockResolvedValueOnce({
      item_code: 'ITEM-BIRYANI',
      sellable: true,
      available_qty,
      reason_code: 'AVAILABLE',
    });

    render(<MenuCard {...baseProps} onClick={vi.fn()} />);
    await waitFor(() => expect(getItemAvailabilityMock).toHaveBeenCalled());

    if (shown) expect(await screen.findByText(shown)).toBeInTheDocument();
    else expect(screen.queryByText(/available|left/i)).not.toBeInTheDocument();
  });

  it('stays clickable and shows no badge for a sellable item', async () => {
    getItemAvailabilityMock.mockResolvedValueOnce({
      item_code: 'ITEM-BIRYANI',
      sellable: true,
      available_qty: 5,
      reason_code: 'AVAILABLE',
    });
    const onClick = vi.fn();

    render(<MenuCard {...baseProps} onClick={onClick} />);

    await waitFor(() => expect(getItemAvailabilityMock).toHaveBeenCalled());
    expect(screen.queryByText(/sold out|not available|unavailable/i)).not.toBeInTheDocument();

    await userEvent.click(screen.getByText('Chicken Biryani'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('disables the card and shows the reason message for a PLAN_EXHAUSTED item', async () => {
    getItemAvailabilityMock.mockResolvedValueOnce({
      item_code: 'ITEM-BIRYANI',
      sellable: false,
      available_qty: 0,
      reason_code: 'PLAN_EXHAUSTED',
    });
    const onClick = vi.fn();

    render(<MenuCard {...baseProps} onClick={onClick} />);

    expect(await screen.findByText('Sold out')).toBeInTheDocument();

    await userEvent.click(screen.getByText('Chicken Biryani'));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('MenuCard image gating', () => {
  beforeEach(() => {
    getItemAvailabilityMock.mockReset();
    getItemAvailabilityMock.mockResolvedValue({
      item_code: 'ITEM-BIRYANI',
      sellable: true,
      available_qty: 5,
      reason_code: 'AVAILABLE',
    });
  });

  it('renders the item image when showImage is true and item_image is provided', async () => {
    render(
      <MenuCard
        {...baseProps}
        item_image="https://example.com/biryani.jpg"
        showImage={true}
      />
    );

    await waitFor(() => expect(getItemAvailabilityMock).toHaveBeenCalled());
    expect(screen.getByRole('img', { name: 'Chicken Biryani' })).toBeInTheDocument();
  });

  it.each([
    ['photos are off', false, 'https://example.com/biryani.jpg'],
    ['the dish has none', true, null],
  ])('shows the name alone when %s, with nothing in place of the photo', async (_case, showImage, item_image) => {
    render(
      <MenuCard
        {...baseProps}
        item_image={item_image}
        showImage={showImage}
      />
    );

    await waitFor(() => expect(getItemAvailabilityMock).toHaveBeenCalled());
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.queryByText('CH')).not.toBeInTheDocument();
  });
});

describe('MenuCard options', () => {
  const open = () => {
    const onClick = vi.fn();
    const onOptions = vi.fn();
    render(<MenuCard {...baseProps} availability={null} onClick={onClick} onOptions={onOptions} />);
    return { card: screen.getByRole('button', { name: 'Chicken Biryani' }), onClick, onOptions };
  };

  it('press and hold opens the options and does not add the dish', () => {
    vi.useFakeTimers();
    try {
      const { card, onClick, onOptions } = open();
      fireEvent.pointerDown(card);
      act(() => void vi.advanceTimersByTime(500));
      fireEvent.pointerUp(card);
      fireEvent.click(card);
      expect(onOptions).toHaveBeenCalledTimes(1);
      expect(onClick).not.toHaveBeenCalled();

      fireEvent.pointerDown(card);
      fireEvent.pointerUp(card);
      fireEvent.click(card);
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a finger that scrolls does not open the options', () => {
    vi.useFakeTimers();
    try {
      const { card, onOptions } = open();
      fireEvent(card, new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
      fireEvent(card, new MouseEvent('pointermove', { bubbles: true, clientX: 0, clientY: 30 }));
      act(() => void vi.advanceTimersByTime(600));
      expect(onOptions).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens from the keyboard and with a right click', () => {
    const { card, onClick, onOptions } = open();
    fireEvent.keyDown(card, { key: 'Enter', shiftKey: true });
    fireEvent.contextMenu(card);
    expect(onOptions).toHaveBeenCalledTimes(2);
    expect(onClick).not.toHaveBeenCalled();
  });
});
