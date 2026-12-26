import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import MenuItemCard from './MenuItemCard'
import { qtyOf, type FlagshipItem } from './menuModel'
import { parseQuery, searchMenu } from './searchIndex'
import type { CartEntry } from '../hooks/useOrderingSession'
import { formatMoney } from '../lib/cartLine'

export interface SearchScreenProps {
  menu: FlagshipItem[]
  cart: Record<string, CartEntry>
  currency?: string | null
  showImage: boolean
  onOpen: (item: FlagshipItem) => void
  onAdd: (item: FlagshipItem) => void
  onClose: () => void
}

/** Full-screen search: instant, local, understands "under 20". */
export default function SearchScreen({ menu, cart, currency, showImage, onOpen, onAdd, onClose }: SearchScreenProps) {
  const { t, dir } = useI18n()
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const results = useMemo(() => searchMenu(menu, deferred), [menu, deferred])
  const { maxPrice } = parseQuery(deferred)
  const searching = deferred.trim().length > 0

  return (
    <div className="hp-fade fixed inset-0 z-40 overflow-y-auto bg-background" dir={dir} role="dialog" aria-modal="true" aria-label={t('web.menu.searchOpen')}>
      <div className="hp-menu__inner sticky top-0 z-10 flex items-center gap-2 bg-background/95 py-3 backdrop-blur" style={{ paddingBlockStart: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}>
        <input
          ref={input}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
          placeholder={t('ordering.menu.searchHintV2')}
          aria-label={t('web.menu.searchOpen')}
          enterKeyHint="search"
          className="h-12 min-w-0 flex-1 rounded-xl border bg-muted/40 px-4 text-base outline-none focus:border-primary"
        />
        <button type="button" onClick={onClose} className="h-12 rounded-xl px-3 text-sm font-medium" aria-label={t('web.menu.searchClose')}>
          {t('web.menu.close')}
        </button>
      </div>
      <div className="hp-menu__inner space-y-3 pb-8">
        {searching && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {maxPrice !== null && <span className="me-2 rounded-full bg-muted px-2 py-0.5">{t('ordering.menu.underChip', { price: formatMoney(maxPrice, currency) })}</span>}
            {t(maxPrice !== null ? 'ordering.menu.dishesFit' : 'ordering.menu.resultCount', { count: results.length })}
          </p>
        )}
        {searching && results.length === 0 && (
          <div className="py-12 text-center">
            <p className="text-lg font-semibold">{t('ordering.empty.searchTitle', { q: deferred.trim() })}</p>
            <p className="text-sm text-muted-foreground">{t('ordering.empty.searchHint')}</p>
          </div>
        )}
        <div className="hp-menu__grid">
          {results.map((item) => (
            <MenuItemCard
              key={item.item}
              item={item}
              qty={qtyOf(cart, item.item)}
              currency={currency}
              showImage={showImage}
              variant="row"
              onOpen={onOpen}
              onAdd={onAdd}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
