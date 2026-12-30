// Mirrors contract/schemas/ServiceMode.json#/$defs/ModesResponse (modes.list).
export type GroupCode = 'DINING' | 'TAKEAWAY'
export type Location = 'AT_TABLE' | 'IN_STORE' | 'AWAY'
export type ProofStep = 'SCAN_TABLE' | 'SCAN_ENTRANCE' | null
export type Timing = 'ASAP' | 'SCHEDULED'

export interface PublicEntry {
  code: string
  group: GroupCode
  label_key: string
  hint_key?: string
  sort?: number
  available: boolean
  reason?: string | null
  proof_step?: ProofStep
  required_fields?: string[]
  timing?: Timing[]
  payment_allowed?: string[]
  ui_step: string | null
  arrival_signal?: boolean
}

export interface ModesGroup {
  code: GroupCode
  label_key: string
  modes: PublicEntry[]
}

export interface ModesResponse {
  groups: ModesGroup[]
  context_filtered: boolean
  location?: Location | null
}
