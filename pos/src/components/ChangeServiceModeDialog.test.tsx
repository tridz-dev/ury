import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ChangeServiceModeDialog from './ChangeServiceModeDialog';

vi.mock('@ury/core', () => ({ call: { post: vi.fn() } }));

describe('ChangeServiceModeDialog', () => {
  it('never offers Delivery and needs a reason', async () => {
    const submit = vi.fn();
    render(
      <ChangeServiceModeDialog open invoice="INV-1" currentMode="COUNTER" hasTable onClose={vi.fn()} submit={submit} />,
    );
    expect(screen.queryByRole('radio', { name: 'Delivery' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'At a table' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change mode' })).toBeDisabled();
  });

  it('hides TABLE without a table', () => {
    render(<ChangeServiceModeDialog open invoice="INV-1" currentMode="COUNTER" onClose={vi.fn()} submit={vi.fn()} />);
    expect(screen.queryByRole('radio', { name: 'At a table' })).toBeNull();
  });

  it('submits mode and reason', async () => {
    const result = { invoice: 'INV-1', from: 'COUNTER', service_mode: 'PICKUP', order_type: 'Take Away', grand_total: 10, kot_banner: 'CHANGED', reprint: 'Success' };
    const submit = vi.fn().mockResolvedValue(result);
    const onChanged = vi.fn();
    const onClose = vi.fn();
    render(
      <ChangeServiceModeDialog open invoice="INV-1" currentMode="COUNTER" onClose={onClose} onChanged={onChanged} submit={submit} />,
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Pickup' }));
    await userEvent.type(screen.getByLabelText('Reason'), 'guest leaving');
    await userEvent.click(screen.getByRole('button', { name: 'Change mode' }));
    expect(submit).toHaveBeenCalledWith('INV-1', 'PICKUP', 'guest leaving');
    expect(onChanged).toHaveBeenCalledWith(result);
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the server error', async () => {
    const submit = vi.fn().mockRejectedValue(new Error('locked'));
    render(<ChangeServiceModeDialog open invoice="INV-1" currentMode="TABLE" onClose={vi.fn()} submit={submit} />);
    await userEvent.type(screen.getByLabelText('Reason'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Change mode' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('locked');
  });
});
