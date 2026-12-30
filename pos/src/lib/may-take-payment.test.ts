import { describe, expect, it } from 'vitest';
import { mayTakePayment } from './may-take-payment';

const profile = (...roles: string[]) => ({ role_allowed_for_billing: roles.map((role) => ({ role })) }) as never;
const user = (roles: string[], name = 'x') => ({ name, roles }) as never;

describe('mayTakePayment', () => {
  it('offers nothing until the profile is loaded', () => {
    expect(mayTakePayment(user(['System Manager'], 'Administrator'), null)).toBe(false);
    expect(mayTakePayment(user(['URY Cashier']), undefined)).toBe(false);
  });

  it.each([
    [['URY Captain'], [], true],
    [['URY Cashier'], ['URY Cashier'], true],
    [['System Manager'], ['URY Cashier'], true],
    [['URY Captain'], ['URY Cashier'], false],
  ])('for roles %j with billing roles %j says %s', (roles, billing, expected) => {
    expect(mayTakePayment(user(roles), profile(...billing))).toBe(expected);
  });

  it('lets Administrator pass, and no one else who is not signed in', () => {
    expect(mayTakePayment(user([], 'Administrator'), profile('URY Cashier'))).toBe(true);
    expect(mayTakePayment(null, profile('URY Cashier'))).toBe(false);
  });
});
