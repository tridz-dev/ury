import type { GroupCode, ModesGroup, ModesResponse, PublicEntry } from './types'

// Gated selector state, derived only from modes.list (no hard-coded mode list).
export type SelectorView =
  | { level: 'empty' }
  | { level: 'groups'; groups: ModesGroup[] }
  | { level: 'modes'; group: ModesGroup; modes: PublicEntry[]; canGoBack: boolean }
  | { level: 'proof'; mode: PublicEntry; group: ModesGroup }
  | { level: 'done'; mode: PublicEntry; group: ModesGroup }

const bySort = (a: PublicEntry, b: PublicEntry) => (a.sort ?? 0) - (b.sort ?? 0)

/** A mode the guest can reach: available now, or reachable through a scan step. */
export function isReachable(m: PublicEntry): boolean {
  return m.available || !!m.proof_step
}

/** Auto-skip only into a mode that is available and needs no proof (9.6 rule 2). */
export function canAutoEnter(m: PublicEntry): boolean {
  return m.available && !m.proof_step
}

/** Groups with at least one reachable child; unreachable children stay listed (disabled with reason). */
export function visibleGroups(resp: ModesResponse): ModesGroup[] {
  return resp.groups
    .map((g) => ({ ...g, modes: [...g.modes].sort(bySort) }))
    .filter((g) => g.modes.some(isReachable))
}

function enter(group: ModesGroup, mode: PublicEntry): SelectorView {
  return mode.available ? { level: 'done', mode, group } : { level: 'proof', mode, group }
}

export function openGroup(group: ModesGroup, canGoBack: boolean): SelectorView {
  // Skip level 2 only for a single listed child; a disabled sibling stays visible with its reason.
  if (group.modes.length === 1 && canAutoEnter(group.modes[0])) return { level: 'done', mode: group.modes[0], group }
  return { level: 'modes', group, modes: group.modes, canGoBack }
}

export function initialView(resp: ModesResponse): SelectorView {
  const groups = visibleGroups(resp)
  if (groups.length === 0) return { level: 'empty' }
  if (groups.length === 1) return openGroup(groups[0], false)
  return { level: 'groups', groups }
}

export function selectGroup(resp: ModesResponse, code: GroupCode): SelectorView {
  const group = visibleGroups(resp).find((g) => g.code === code)
  if (!group) return initialView(resp)
  return openGroup(group, visibleGroups(resp).length > 1)
}

export function selectMode(resp: ModesResponse, groupCode: GroupCode, modeCode: string): SelectorView {
  const group = visibleGroups(resp).find((g) => g.code === groupCode)
  const mode = group?.modes.find((m) => m.code === modeCode)
  if (!group || !mode || !isReachable(mode)) return initialView(resp)
  return enter(group, mode)
}

/** Taps a guest needs before a mode is chosen (0 table, 1 kiosk, 2 home). */
export function tapsToMode(resp: ModesResponse): number {
  const v = initialView(resp)
  if (v.level === 'done') return 0
  if (v.level !== 'groups') return 1
  const g = v.groups[0]
  return openGroup(g, true).level === 'done' ? 1 : 2
}
