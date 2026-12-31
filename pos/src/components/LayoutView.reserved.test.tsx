import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import LayoutView from './LayoutView';
import type { Table } from '../lib/table-api';

vi.mock('@ury/core', async (original) => ({
  ...(await original<typeof import('@ury/core')>()),
  call: { get: vi.fn(), post: vi.fn() },
}));

const table = (name: string) => ({ name, occupied: 0, no_of_seats: 4, table_shape: 'Square' }) as unknown as Table;

describe('the table plan', () => {
  it('does not call a reserved table Available', () => {
    render(
      <LayoutView
        selectedRoom="Main Hall"
        tables={[table('T5'), table('T6')]}
        reservedAtByTable={new Map([['T5', '2026-12-31 18:05:00']])}
        onBackToGrid={() => undefined}
      />
    );
    expect(screen.getByText(/^Reserved 6:05/)).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByText('T5'));
    expect(screen.queryByText('Available')).toBeNull();
    expect(screen.getAllByText(/^Reserved 6:05/)).toHaveLength(2);
    fireEvent.mouseDown(screen.getByText('T6'));
    expect(screen.getByText('Available')).toBeInTheDocument();
  });
});
