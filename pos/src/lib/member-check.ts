import { useEffect, useState } from 'react';
import { loyaltyConfig, LoyaltyError, posLoyaltyApi, type LoyaltyMember } from './pos-loyalty-api';

/**
 * Is this customer a loyalty member? Asked without anybody pressing a button, so it is sparing: one request per phone
 * number, kept in memory only, and never more than half of what the server allows a user per minute (30), so that a
 * cashier who looks a number up is not refused. It tells name, tier and "has points", never the balance.
 */
export type MemberCheck =
  /** Nothing to ask: no usable phone number, or loyalty is off. */
  | { state: 'none' }
  | { state: 'checking' }
  | { state: 'member'; member: LoyaltyMember }
  | { state: 'not_member' }
  /** Several customers have the number, so nothing tells which one is meant. */
  | { state: 'shared' }
  | { state: 'unavailable' };

const KEEP_MS = 5 * 60_000;
const KEEP_FAILED_MS = 60_000;
const PER_MINUTE = 15;

interface Entry {
  until: number;
  answer?: MemberCheck;
  asked: Promise<MemberCheck>;
}
const known = new Map<string, Entry>();
let recent: number[] = [];

const NONE: MemberCheck = { state: 'none' };

/** The number as it is sent, or null for none: too short, or a filler such as 0000000000. */
export function usablePhone(raw?: string | null): string | null {
  const phone = (raw ?? '').replace(/[^\d+]/g, '');
  const digits = phone.replace(/\D/g, '');
  return digits.length < 6 || /^(\d)\1*$/.test(digits) ? null : phone;
}

async function ask(phone: string): Promise<MemberCheck> {
  const now = Date.now();
  recent = recent.filter((at) => at > now - 60_000);
  if (recent.length >= PER_MINUTE) return { state: 'unavailable' };
  recent.push(now);
  try {
    const member = await posLoyaltyApi.lookup(phone);
    return member.found ? { state: 'member', member } : { state: 'not_member' };
  } catch (err) {
    const code = err instanceof LoyaltyError ? err.code : undefined;
    if (code === 'NOT_A_MEMBER' || code === 'NOT_FOUND') return { state: 'not_member' };
    if (code === 'PHONE_SHARED') return { state: 'shared' };
    // Not something to try again: the cashier can still look the guest up.
    return code === 'INVALID_PHONE' || code === 'OPTED_OUT' ? NONE : { state: 'unavailable' };
  }
}

function check(phone: string): Entry {
  const kept = known.get(phone);
  if (kept && kept.until > Date.now()) return kept;
  const entry: Entry = { until: Date.now() + KEEP_MS, asked: ask(phone) };
  void entry.asked.then((answer) => {
    entry.answer = answer;
    if (answer.state === 'unavailable') entry.until = Date.now() + KEEP_FAILED_MS;
  });
  known.set(phone, entry);
  return entry;
}

/** The cashier found or enrolled this member: no need to ask again. */
export function rememberMember(phone: string, member: LoyaltyMember) {
  const answer: MemberCheck = { state: 'member', member };
  known.set(phone, { until: Date.now() + KEEP_MS, answer, asked: Promise.resolve(answer) });
}

export function forgetMembers() {
  known.clear();
  recent = [];
}

/** Asks once per number, however often the page draws itself. `again` asks anew after a failure. */
export function useMemberCheck(rawPhone?: string | null): MemberCheck & { again: () => void } {
  const phone = loyaltyConfig() ? usablePhone(rawPhone) : null;
  const [turn, setTurn] = useState(0);
  const [answered, setAnswered] = useState<{ phone: string; answer: MemberCheck } | null>(null);

  useEffect(() => {
    if (!phone) return;
    let live = true;
    void check(phone).asked.then((answer) => live && setAnswered({ phone, answer }));
    return () => {
      live = false;
    };
  }, [phone, turn]);

  const again = () => {
    if (!phone) return;
    known.delete(phone);
    setAnswered(null);
    setTurn((n) => n + 1);
  };
  const answer: MemberCheck = !phone
    ? NONE
    : answered?.phone === phone
      ? answered.answer
      : (known.get(phone)?.answer ?? { state: 'checking' });
  return { ...answer, again };
}
