import type { ModesResponse, PublicEntry } from './types'

const TABLE: PublicEntry = { code: 'TABLE', group: 'DINING', label_key: 'mode.TABLE', sort: 10, available: true, ui_step: 'table.confirm' }
const COUNTER: PublicEntry = { code: 'COUNTER', group: 'DINING', label_key: 'mode.COUNTER', sort: 20, available: true, ui_step: 'counter.number' }
const PICKUP: PublicEntry = { code: 'PICKUP', group: 'TAKEAWAY', label_key: 'mode.PICKUP', sort: 30, available: true, ui_step: 'pickup.time', timing: ['ASAP', 'SCHEDULED'] }
const DELIVERY: PublicEntry = { code: 'DELIVERY', group: 'TAKEAWAY', label_key: 'mode.DELIVERY', sort: 40, available: true, ui_step: 'delivery.address' }

const groups = (dining: PublicEntry[], takeaway: PublicEntry[]) => [
  { code: 'DINING' as const, label_key: 'group.dining', modes: dining },
  { code: 'TAKEAWAY' as const, label_key: 'group.takeaway', modes: takeaway },
]

/** Fixtures shaped like modes.list for each entry context. */
export const MOCK_MODES: Record<string, ModesResponse> = {
  home: {
    context_filtered: false,
    location: 'AWAY',
    groups: groups(
      [
        { ...TABLE, available: false, reason: 'SM_LOCATION_UNPROVEN', proof_step: 'SCAN_TABLE' },
        { ...COUNTER, available: false, reason: 'SM_LOCATION_UNPROVEN', proof_step: 'SCAN_ENTRANCE' },
      ],
      [PICKUP, DELIVERY],
    ),
  },
  kiosk: {
    context_filtered: true,
    location: 'IN_STORE',
    groups: groups([COUNTER], [{ ...PICKUP, timing: ['ASAP'], ui_step: null }]),
  },
  table: { context_filtered: true, location: 'AT_TABLE', groups: groups([TABLE], []) },
  takeawayOnly: { context_filtered: false, location: 'AWAY', groups: groups([], [PICKUP, DELIVERY]) },
  deliveryDisabled: {
    context_filtered: false,
    location: 'AWAY',
    groups: groups([], [PICKUP, { ...DELIVERY, available: false, reason: 'SM_DELIVERY_UNAVAILABLE' }]),
  },
  homeDiningOneProof: {
    context_filtered: false,
    location: 'AWAY',
    groups: groups([{ ...COUNTER, available: false, reason: 'SM_LOCATION_UNPROVEN', proof_step: 'SCAN_ENTRANCE' }], [PICKUP]),
  },
  none: { context_filtered: true, location: null, groups: groups([], []) },
}

/** Loads modes.list through an injected fetcher (the mock by default). */
export async function loadModes(
  branch: string,
  fetcher: (branch: string) => Promise<ModesResponse> = async () => MOCK_MODES.home,
): Promise<ModesResponse> {
  return fetcher(branch)
}
