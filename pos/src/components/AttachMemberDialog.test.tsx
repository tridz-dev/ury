import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { call } from '@ury/core';
import AttachMemberDialog, { attachMember } from './AttachMemberDialog';

vi.mock('@ury/core', () => ({ call: { post: vi.fn() } }));

const member = { member_ref: 'HM-00012', tier: 'Gold', display_name: 'Asha', phone_masked: '+97150****21' };

describe('AttachMemberDialog', () => {
  it('scans a card code and hands off the order', async () => {
    const submit = vi.fn().mockResolvedValue(member);
    const onAttached = vi.fn();
    render(<AttachMemberDialog open order="INV-1" onClose={vi.fn()} onAttached={onAttached} submit={submit} />);
    expect(screen.getByRole('button', { name: 'Attach' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Card code'), 'tok-abcdef{enter}');
    expect(submit).toHaveBeenCalledWith({ card_token: 'tok-abcdef' }, 'INV-1');
    expect(onAttached).toHaveBeenCalledWith(member);
    expect(screen.getByTestId('attached-member')).toHaveTextContent('Asha');
  });

  it('looks up by phone with digits only', async () => {
    const submit = vi.fn().mockResolvedValue(member);
    render(<AttachMemberDialog open onClose={vi.fn()} submit={submit} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Phone' }));
    await userEvent.type(screen.getByLabelText('Phone number'), '+971 50 123 4521');
    await userEvent.click(screen.getByRole('button', { name: 'Attach' }));
    expect(submit).toHaveBeenCalledWith({ phone: '+971501234521' }, undefined);
  });

  it('explains a reused card code', async () => {
    const submit = vi.fn().mockRejectedValue({ error: { code: 'FORBIDDEN', details: { reason: 'card_token_used' } } });
    render(<AttachMemberDialog open onClose={vi.fn()} submit={submit} />);
    await userEvent.type(screen.getByLabelText('Card code'), 'tok-reused{enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('already used');
  });

  it('shows not found', async () => {
    const submit = vi.fn().mockRejectedValue({ code: 'NOT_FOUND' });
    render(<AttachMemberDialog open onClose={vi.fn()} submit={submit} />);
    await userEvent.type(screen.getByLabelText('Card code'), 'tok-none{enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('No member found.');
  });

  it('renders nothing when closed', () => {
    const { container } = render(<AttachMemberDialog open={false} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('attachMember', () => {
  const provide = (identify?: unknown) => vi.stubGlobal('frappe', { boot: { ury_member_lookup: { identify } } });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(call.post).mockReset();
  });

  it('calls nothing when no app provides a lookup', async () => {
    for (const identify of [undefined, '', '../../evil', 7]) {
      provide(identify);
      await expect(attachMember({ card_token: 'tok' })).rejects.toThrow('not available');
    }
    expect(call.post).not.toHaveBeenCalled();
  });

  it('calls the method the app provides and returns the member', async () => {
    provide('member_app.api.identify');
    vi.mocked(call.post).mockResolvedValue({ message: member });
    await expect(attachMember({ card_token: 'tok' }, 'INV-1')).resolves.toEqual(member);
    expect(call.post).toHaveBeenCalledWith('member_app.api.identify', { card_token: 'tok', order: 'INV-1' });
  });

  it('throws an error envelope', async () => {
    provide('member_app.api.identify');
    vi.mocked(call.post).mockResolvedValue({ error: { code: 'NOT_FOUND' } });
    await expect(attachMember({ phone: '0501234' })).rejects.toEqual({ error: { code: 'NOT_FOUND' } });
  });
});
