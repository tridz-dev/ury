import type { PosProfileCombined } from './pos-profile-api';

/** Whether this is a customer the POS Profile puts on a bill when nobody is named, for any order type. */
export function isUnnamedCustomer(profile: PosProfileCombined | null | undefined, customer: string): boolean {
  return [profile?.default_customer, ...Object.values(profile?.order_type_customer_map ?? {})].some(
    (entry) => entry?.customer === customer
  );
}
