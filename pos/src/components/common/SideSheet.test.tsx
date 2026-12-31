import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SideSheet from './SideSheet';

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <SideSheet open={open} onClose={() => setOpen(false)} title="Loyalty" footer={<button>Apply</button>}>
        <p>Body text</p>
        <input aria-label="Phone" />
      </SideSheet>
      <button>Behind</button>
    </>
  );
}

const openSheet = async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole('button', { name: 'Open' }));
  return user;
};

describe('SideSheet', () => {
  it('is a named modal dialog that takes focus', async () => {
    await openSheet();
    expect(screen.getByRole('dialog', { name: 'Loyalty' })).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('keeps Tab inside, in both directions', async () => {
    const user = await openSheet();
    const close = screen.getByRole('button', { name: 'Close' });
    const apply = screen.getByRole('button', { name: 'Apply' });
    await user.tab({ shift: true });
    expect(apply).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
  });

  it('keeps Tab inside after a tap on plain text', async () => {
    const user = await openSheet();
    await user.click(screen.getByText('Body text'));
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Apply' })).toHaveFocus();
  });

  it.each([
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['the close button', (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Close' }))],
  ])('closes with %s and returns focus to the opener', async (_name, close) => {
    const user = await openSheet();
    await close(user);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('sits on the end side using logical classes only, so it mirrors in right-to-left', async () => {
    await openSheet();
    const dialog = screen.getByRole('dialog');
    const panel = screen.getByText('Body text').parentElement!.parentElement!;
    expect(dialog).toHaveClass('justify-end', 'items-stretch');
    expect(panel).toHaveClass('border-s', 'w-full', 'lg:max-w-md');
    expect(`${dialog.className} ${panel.className}`).not.toMatch(/\b(left|right|ml|mr|pl|pr|border-[lr])-/);
  });
});
