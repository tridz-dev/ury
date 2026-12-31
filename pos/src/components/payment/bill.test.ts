import { describe, expect, it } from 'vitest';
import { nextNotes, savedDiscount } from './bill';

describe('nextNotes', () => {
  it.each([
    [105, [110, 150, 200]],
    [125, [130, 150, 200]],
    [20, [25, 30, 50]],
    [2500, [2550, 2600, 3000]],
    [0.75, [5, 10, 50]],
    [0, []],
  ])('for %s', (due, notes) => {
    expect(nextNotes(due)).toEqual(notes);
  });
});

it('reads the saved discount: a percentage wins over its amount', () => {
  const bill = { additional_discount_percentage: 10, discount_amount: 12.5 } as Parameters<typeof savedDiscount>[0];
  expect(savedDiscount(bill)).toEqual({ type: 'percentage', value: 10 });
  expect(savedDiscount({ ...bill, additional_discount_percentage: 0 })).toEqual({ type: 'amount', value: 12.5 });
  expect(savedDiscount({ ...bill, additional_discount_percentage: 0, discount_amount: 0 })).toEqual({ type: 'percentage', value: null });
});
