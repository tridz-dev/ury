import { expect, it } from 'vitest';
import { isClearRefusal, isUnanswered, pendingSendStep } from './pending-send';
import { NoAnswerError } from './time-limit';

const HOUR = 3_600_000;
const kept = { user: 'a', at: 10 * HOUR };

it.each([
  ['at once', 'a', 0, 'repeat'],
  ['after five minutes', 'a', HOUR / 12, 'look'],
  ['after twelve hours', 'a', 12 * HOUR + 1, 'stop'],
  ['with the clock set back', 'a', -HOUR, 'stop'],
  ['for another user', 'b', 0, 'stop'],
  ['for nobody', undefined, 0, 'stop'],
])('settles a kept send %s', (_, user, age, step) => {
  expect(pendingSendStep(kept, user, kept.at + age)).toBe(step);
});

it('does not take a timeout or a crash for a refusal', () => {
  for (const error of [{ httpStatus: 408 }, { httpStatus: 500 }, { httpStatus: 0 }, new NoAnswerError()]) {
    expect(isClearRefusal(error, false)).toBe(false);
    expect(isUnanswered(error)).toBe(true);
  }
  expect(isClearRefusal({ httpStatus: 417 }, false)).toBe(true);
  expect(isUnanswered({ httpStatus: 417 })).toBe(false);
});
