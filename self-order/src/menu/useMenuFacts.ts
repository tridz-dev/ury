import { useEffect, useMemo, useState } from 'react'
import type { MenuItem, OrderingContext } from '../lib/api'
import { fetchMenuFacts, mergeMenuFacts, type MenuFacts } from './menuFacts'
import type { FlagshipItem } from './menuModel'

/** The menu, decorated once the server's facts arrive (after first paint, never blocking it). */
export function useMenuFacts(
  menu: MenuItem[],
  context: Pick<OrderingContext, 'session' | 'portal' | 'capabilities'> | null,
  locale: string,
): { menu: FlagshipItem[]; priceFinal: boolean } {
  const [facts, setFacts] = useState<{ session: string; data: MenuFacts | null } | null>(null)
  const method = context?.portal?.menu_facts
  const session = context?.session
  useEffect(() => {
    if (!method || !session) return
    let live = true
    fetchMenuFacts(method, session).then((data) => live && setFacts({ session, data }))
    return () => {
      live = false
    }
  }, [method, session])
  const current = facts && facts.session === session ? facts.data : null
  const descriptions = context?.capabilities.show_item_descriptions !== false
  const merged = useMemo(() => mergeMenuFacts(menu, current, locale, descriptions), [menu, current, locale, descriptions])
  return { menu: merged, priceFinal: current?.price_final === true }
}
