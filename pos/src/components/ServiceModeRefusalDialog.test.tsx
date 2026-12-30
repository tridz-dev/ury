import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ServiceModeRefusalDialog from './ServiceModeRefusalDialog';
import { parseServiceModeRefusal, type ServiceModeRefusal } from '../lib/service-mode-refusal';

// The shape frappe-js-sdk rejects with for sync_order's SM_* refusal.
const sdkError = (payload: Record<string, unknown>) => ({
  httpStatus: 417,
  exc_type: 'UryValidationError',
  _server_messages: JSON.stringify([JSON.stringify({ message: 'Dine In orders are not enabled for this branch (TABLE)' })]),
  error_payload: payload,
});

const refusal = (over: Partial<ServiceModeRefusal> = {}): ServiceModeRefusal => ({
  code: 'SM_MODE_DISABLED',
  message: 'Dine In orders are not enabled for this branch (TABLE)',
  orderType: 'Dine In',
  modes: 'TABLE',
  overrideRole: 'POS Override',
  canOverride: false,
  reasonGiven: false,
  ...over,
});

describe('parseServiceModeRefusal', () => {
  it('reads the structured payload', () => {
    const r = parseServiceModeRefusal(
      sdkError({ code: 'SM_MODE_DISABLED', order_type: 'Dine In', modes: 'TABLE', override_role: 'POS Override', can_override: true, reason_given: false }),
    );
    expect(r).toEqual({
      code: 'SM_MODE_DISABLED',
      message: 'Dine In orders are not enabled for this branch (TABLE)',
      orderType: 'Dine In',
      modes: 'TABLE',
      overrideRole: 'POS Override',
      canOverride: true,
      reasonGiven: false,
    });
  });

  it('ignores other errors', () => {
    expect(parseServiceModeRefusal(null)).toBeNull();
    expect(parseServiceModeRefusal({ _server_messages: '[]' })).toBeNull();
    expect(parseServiceModeRefusal(sdkError({ field: 'x' }))).toBeNull();
    expect(parseServiceModeRefusal(sdkError({ code: 'TABLE_OCCUPIED' }))).toBeNull();
  });

  it('never grants override unless the server says so', () => {
    const r = parseServiceModeRefusal(sdkError({ code: 'SM_MODE_DISABLED', can_override: 'yes' }));
    expect(r?.canOverride).toBe(false);
  });
});

describe('ServiceModeRefusalDialog', () => {
  it('renders nothing without a refusal', () => {
    const { container } = render(<ServiceModeRefusalDialog refusal={null} onOverride={vi.fn()} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the refusal without an override field for other roles', async () => {
    const onClose = vi.fn();
    render(<ServiceModeRefusalDialog refusal={refusal()} onOverride={vi.fn()} onClose={onClose} />);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('sm-refusal-message')).toHaveTextContent('Dine In orders are not enabled');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByTestId('sm-refusal-no-override')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('names the override role when a reason was refused', () => {
    render(<ServiceModeRefusalDialog refusal={refusal({ reasonGiven: true })} onOverride={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId('sm-refusal-no-override')).toHaveTextContent('POS Override');
  });

  it('needs a reason, then resends with it', async () => {
    const onOverride = vi.fn().mockResolvedValue(undefined);
    render(<ServiceModeRefusalDialog refusal={refusal({ canOverride: true })} onOverride={onOverride} onClose={vi.fn()} />);
    const send = screen.getByRole('button', { name: 'Send with override' });
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Override reason'), '  regular guest  ');
    await userEvent.click(send);
    expect(onOverride).toHaveBeenCalledWith('regular guest');
  });

  it('keeps the dialog open with the error when the resend fails', async () => {
    const onOverride = vi.fn().mockRejectedValue(new Error('Still refused'));
    render(<ServiceModeRefusalDialog refusal={refusal({ canOverride: true })} onOverride={onOverride} onClose={vi.fn()} />);
    await userEvent.type(screen.getByLabelText('Override reason'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Send with override' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Still refused');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
