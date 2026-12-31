import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Button, SegmentedControl, Tabs, TabsList, TabsTrigger, cn, selectedClass } from '@ury/ui';
import { formatCurrency } from '@ury/core';

const selected = selectedClass.split(' ');

describe('system rules', () => {
  it('has a 44px and a 56px button size', () => {
    render(
      <>
        <Button size="touch">touch</Button>
        <Button size="xl">xl</Button>
      </>
    );
    expect(screen.getByRole('button', { name: 'touch' })).toHaveClass('h-11', 'text-sm');
    expect(screen.getByRole('button', { name: 'xl' })).toHaveClass('h-14', 'text-lg');
  });

  it('keeps an added text step next to a text colour', () => {
    expect(cn('text-13', 'text-muted-foreground')).toBe('text-13 text-muted-foreground');
    expect(cn('text-sm', 'text-28')).toBe('text-28');
  });

  it('marks a chosen tab and segment the same way', () => {
    render(
      <>
        <Tabs value="a">
          <TabsList>
            <TabsTrigger value="a">tab</TabsTrigger>
          </TabsList>
        </Tabs>
        <SegmentedControl value="b" onChange={() => {}} options={[{ value: 'b', label: 'segment' }]} />
        <Button variant="tab" data-selected>button tab</Button>
      </>
    );
    expect(screen.getByRole('tab')).toHaveClass(...selected);
    expect(screen.getByRole('radio')).toHaveClass(...selected);
    expect(screen.getByRole('button', { name: 'button tab' })).toHaveClass(
      ...selected.map((name) => `data-[selected=true]:${name}`).filter((name) => !name.endsWith(':border'))
    );
  });

  it('writes a fraction with all its decimals and a whole amount with none', () => {
    expect(formatCurrency(112.5, 'AED')).toMatch(/112\.50/);
    expect(formatCurrency(112, 'AED')).not.toMatch(/\./);
    expect(formatCurrency(1.5, 'KWD')).toMatch(/1\.500/);
  });

  // jsdom lays nothing out: the positions are proved in findings/pos-system-shots/. This guards the rules.
  it('moves toasts off the buttons of a dialog and of the cart drawer', async () => {
    // Read from disk: the test runner empties CSS imports. The indirect name keeps Node types out of the app's build.
    const fs = 'node:fs';
    const { readFileSync } = await import(/* @vite-ignore */ fs);
    const toastCss: string = readFileSync('../packages/ui/src/components/toast.css', 'utf8');
    expect(toastCss).toContain(":has([aria-modal='true'], .fixed.inset-0)");
    expect(toastCss).toContain(':has(aside.absolute)');
  });
});
