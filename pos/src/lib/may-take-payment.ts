import { derivePOSCapabilities } from '@ury/core';

type User = Parameters<typeof derivePOSCapabilities>[0];
type Profile = Parameters<typeof derivePOSCapabilities>[1];

/**
 * Whether to offer payment. The server decides; this follows its rule so nothing is offered that it will refuse:
 * a billing role of the POS Profile (a profile that names none limits nobody), or Administrator or System Manager.
 * Nothing is offered until the profile is known.
 */
export function mayTakePayment(user: User, posProfile: Profile | undefined): boolean {
  if (!posProfile) return false;
  if (!posProfile.role_allowed_for_billing?.length) return true;
  return (
    user?.name === 'Administrator' ||
    Boolean(user?.roles?.includes('System Manager')) ||
    derivePOSCapabilities(user, posProfile).canSettlePayment
  );
}
