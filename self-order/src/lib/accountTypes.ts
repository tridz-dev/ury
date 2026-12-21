/** Shapes returned by the portal's account endpoints (order history, reorder, saved addresses). */
export interface MyOrder {
  order: string
  placed_at: string
  status: string
  status_label?: string
  order_type?: string | null
  total?: number | null
  currency?: string | null
  /** Null until the loyalty engine has confirmed the points for this order. */
  points_earned: number | null
  can_cancel: boolean
}

export interface SavedAddress {
  name: string
  address_label?: string | null
  area?: string | null
  postcode?: string | null
  address: string
  notes?: string | null
  is_default?: number | boolean | null
}

export interface ReorderLine {
  item: string
  item_name?: string
  qty: number
  comment?: string
}

export interface ReorderPayload {
  order: string
  order_type?: string | null
  items: ReorderLine[]
  /** Names of items that are no longer on the menu. */
  unavailable: string[]
}

export const MAX_SAVED_ADDRESSES = 5

export const isDefaultAddress = (a: SavedAddress) => a.is_default === 1 || a.is_default === true
