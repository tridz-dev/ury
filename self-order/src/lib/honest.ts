/**
 * Honest social proof (FLAGSHIP_SPEC §7.2). The only way a widget gets a
 * badge or proof line: every number comes from server-counted `merch` /
 * `branch_stats` (POS Invoices of this branch); absent data shows nothing.
 * Interface frozen by the spec; thresholds default to §7 and can be
 * overridden from brand config (`ordering.merch.*`).
 */

export interface MerchStats {
  orders_7d?: number
  orders_today?: number
  rank_7d?: number
  repeat_rate_30d?: number
  distinct_members_30d?: number
  chef_pick?: boolean | number
  new_until?: string
  stock_left?: number
  /** True only when stock_left is a counted POS batch. */
  stock_counted?: boolean
  available_until?: string
  available_from?: string
}

export interface HonestItem {
  item: string
  disabled?: number
  merch?: MerchStats
}

export interface BranchStats {
  orders_7d_total?: number
  orders_today_total?: number
  /** orders_7d of the rank-2 item, for the "#1 this week" lead check. */
  rank2_orders_7d?: number
  /** rank_7d cut-off of the top 10% (inclusive). */
  top10_rank?: number
  computed_at?: string
}

export type SignalSlot = 'rowBadge' | 'rowProof' | 'sheetProof' | 'sheetRepeat'

export type Signal =
  | { kind: 'soldOut' }
  | { kind: 'onlyLeft'; n: number }
  | { kind: 'until'; time: string }
  | { kind: 'top' }
  | { kind: 'chef' }
  | { kind: 'popular' }
  | { kind: 'new' }
  | { kind: 'orderedWeek'; n: number; display: string }
  | { kind: 'repeat'; p: number; d: number }

export const HONEST_DEFAULTS = {
  topMinOrders: 20,
  topLead: 1.2,
  popularMinOrders: 15,
  popularBranchMin: 150,
  proofMinOrders: 20,
  repeatMinMembers: 30,
  repeatMinPct: 40,
  onlyLeftMax: 5,
}

/** "47" below 50, else floored to tens with a plus: "140+". */
export function proofCount(n: number): string {
  return n < 50 ? String(n) : `${Math.floor(n / 10) * 10}+`
}

function today(now: Date): string {
  return now.toISOString().slice(0, 10)
}

function badge(item: HonestItem, stats: BranchStats, now: Date, c = HONEST_DEFAULTS): Signal | null {
  const m = item.merch ?? {}
  if (item.disabled) return { kind: 'soldOut' }
  if (m.stock_counted && typeof m.stock_left === 'number' && m.stock_left > 0 && m.stock_left <= c.onlyLeftMax) {
    return { kind: 'onlyLeft', n: m.stock_left }
  }
  if (m.available_until) return { kind: 'until', time: m.available_until }
  const o7 = m.orders_7d ?? 0
  if (
    m.rank_7d === 1 &&
    o7 >= c.topMinOrders &&
    typeof stats.rank2_orders_7d === 'number' &&
    o7 >= c.topLead * stats.rank2_orders_7d
  ) {
    return { kind: 'top' }
  }
  if (m.chef_pick) return { kind: 'chef' }
  if (
    typeof m.rank_7d === 'number' &&
    typeof stats.top10_rank === 'number' &&
    m.rank_7d <= stats.top10_rank &&
    o7 >= c.popularMinOrders &&
    (stats.orders_7d_total ?? 0) >= c.popularBranchMin
  ) {
    return { kind: 'popular' }
  }
  if (m.new_until && m.new_until >= today(now)) return { kind: 'new' }
  return null
}

function ordered(item: HonestItem, c = HONEST_DEFAULTS): Signal | null {
  const n = item.merch?.orders_7d ?? 0
  return n >= c.proofMinOrders ? { kind: 'orderedWeek', n, display: proofCount(n) } : null
}

export function resolveSignal(
  item: HonestItem,
  stats: BranchStats,
  slot: SignalSlot,
  now: Date = new Date(),
): Signal | null {
  switch (slot) {
    case 'rowBadge':
      return badge(item, stats, now)
    case 'rowProof':
      // One quiet signal per row: the proof line only when there is no badge.
      return badge(item, stats, now) ? null : ordered(item)
    case 'sheetProof':
      return item.disabled ? null : ordered(item)
    case 'sheetRepeat': {
      const m = item.merch ?? {}
      const d = m.distinct_members_30d ?? 0
      const raw = m.repeat_rate_30d ?? 0
      const pct = raw <= 1 ? raw * 100 : raw
      const p = Math.floor(pct / 5) * 5
      return d >= HONEST_DEFAULTS.repeatMinMembers && pct >= HONEST_DEFAULTS.repeatMinPct ? { kind: 'repeat', p, d } : null
    }
  }
}
