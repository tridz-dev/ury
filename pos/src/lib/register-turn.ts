import { useCallback, useEffect, useRef } from 'react';

/**
 * Who may write the order in the register after a wait. Everything that opens, empties or replaces the
 * order there starts a new turn, so an answer that comes in late for an earlier one can be told apart.
 */
let turn = 0;
let tap = 0;

/** Starts a new turn. The function it returns says whether it is still the latest. */
export const takeTurn = () => {
  const mine = ++turn;
  return () => mine === turn;
};

/** Whether nothing has replaced the order since now. */
export const watchTurn = () => {
  const seen = turn;
  return () => seen === turn;
};

/**
 * For a tap that opens an order after asking the server something: call it at the tap, and after each wait
 * go on only while the function it returns says so. It does not when the page was left, another order was
 * tapped or the register has changed.
 */
export function useOpenOrderTap() {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return useCallback(() => {
    const mine = ++tap;
    const same = watchTurn();
    return () => shown.current && mine === tap && same();
  }, []);
}
