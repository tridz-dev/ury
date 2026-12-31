const PRIVILEGED_ROLES = ['URY Manager', 'URY Admin', 'URY Owner', 'System Manager'];

/** True when URY Cashier is held without any management/admin role. */
export const isCashierOnly = (roles?: string[] | null): boolean =>
  Boolean(roles?.includes('URY Cashier')) && !PRIVILEGED_ROLES.some((r) => roles?.includes(r));

const TITLES = [
  ['URY Owner', 'owner'],
  ['URY Admin', 'admin'],
  ['URY Manager', 'manager'],
  ['URY Cashier', 'cashier'],
  ['URY Captain', 'captain'],
] as const;

/** The highest restaurant role the user holds, as a word under their name; none of them, no word. */
export const roleTitle = (roles?: string[] | null) => TITLES.find(([role]) => roles?.includes(role))?.[1] ?? null;
