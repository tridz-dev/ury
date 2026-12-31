import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import TableReservationTimeline from './TableReservationTimeline';
import type { TableReservation } from '../lib/table-api';

const booking = { name: 'R1', reserved_table: 'T5', customer_name: 'Guest One', status: 'Confirmed', reserved_at: '2026-12-31 06:00:00' } as TableReservation;

describe('the reservation timeline', () => {
  const scrollTo = vi.fn();
  // jsdom has no scrolling.
  beforeEach(() => {
    scrollTo.mockReset();
    Element.prototype.scrollTo = scrollTo;
  });
  afterEach(() => vi.restoreAllMocks());

  it('places a booking from the start edge, so it sits under its hour in Arabic too', () => {
    render(<TableReservationTimeline reservations={[booking]} selectedDate={new Date(2026, 0, 1)} />);
    const block = screen.getByText('Guest One').closest<HTMLElement>('.absolute')!;
    expect(block.style.insetInlineStart).toBe('720px');
    expect(block.style.left).toBe('');
  });

  it('leaves the phone number and the second start time off a one-hour card', () => {
    const phone = { ...booking, customer_phone: '0000000000' };
    const view = render(<TableReservationTimeline reservations={[phone]} selectedDate={new Date(2026, 0, 1)} />);
    expect(screen.getByText('06:00 - 07:00')).toBeInTheDocument();
    const card = () => within(screen.getByText('Guest One').closest<HTMLElement>('.absolute')!);
    expect(card().queryByText('06:00')).toBeNull();
    expect(screen.queryByText('0000000000')).toBeNull();
    view.rerender(<TableReservationTimeline reservations={[{ ...phone, duration_minutes: 120 }]} selectedDate={new Date(2026, 0, 1)} />);
    expect(card().getByText('06:00')).toBeInTheDocument();
    expect(screen.getByText('0000000000')).toBeInTheDocument();
  });

  it("moves to the current hour once today's bookings have loaded", () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => (run(0), 0));
    const today = new Date();
    const view = render(<TableReservationTimeline reservations={[]} selectedDate={today} loading />);
    view.rerender(<TableReservationTimeline reservations={[booking]} selectedDate={today} />);
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
  });
});
