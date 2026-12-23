import { lazy, Suspense, useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import '../ui/flagship/motion.css'
import './menu.css'
import type { CartEntry } from '../hooks/useOrderingSession'
import { formatMoney } from '../lib/cartLine'
import { useI18n } from '../i18n'
import MenuItemCard from './MenuItemCard'
import { buildRails, buildSections, qtyOf, type FlagshipItem } from './menuModel'

// Overlays load on first use so the menu's first paint carries only the list.
const ItemSheet = lazy(() => import('./ItemSheet'))
const SearchScreen = lazy(() => import('./SearchScreen'))
const CartPeek = lazy(() => import('./CartPeek'))

export interface MenuHomeProps {
  menu: FlagshipItem[]
  cart: Record<string, CartEntry>
  cartLines: CartEntry[]
  cartCount: number
  cartTotal: number
  priceFinal?: boolean
  currency?: string | null
  title: string
  subtitle?: string | null
  showImages: boolean
  detailEnabled: boolean
  loading?: boolean
  error?: string | null
  /** The running table order, rendered above the menu when present. */
  orderSoFar?: ReactNode
  onAdd: (item: FlagshipItem, options?: { variant?: string; addons?: string[]; comment?: string }) => void
  onDecrement: (lineKey: string) => void
  onOpenDetail: (itemCode: string) => void
  onViewCart: () => void
  onStartOver?: () => void
}

const SKELETON_ROWS = 6
/** Cards above the fold load eagerly with high priority. */
const PRIORITY_CARDS = 4

/** Flagship menu home for the web: header, search, honest rails, sections, cart bar. */
export default function MenuHome(props: MenuHomeProps) {
  const { menu, cart, cartLines, cartCount, cartTotal, currency, showImages, onAdd } = props
  const { t, dir, locale } = useI18n()
  const sections = useMemo(() => buildSections(menu, t('web.menu.title')), [menu, t])
  const rails = useMemo(() => buildRails(menu), [menu])
  const [active, setActive] = useState<string | null>(null)
  const [sheetItem, setSheetItem] = useState<FlagshipItem | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [peekOpen, setPeekOpen] = useState(false)
  const sectionRefs = useRef(new Map<string, HTMLElement>())

  const open = useCallback((item: FlagshipItem) => setSheetItem(item), [])
  const add = useCallback((item: FlagshipItem) => onAdd(item), [onAdd])

  const jumpTo = (course: string) => {
    setActive(course)
    sectionRefs.current.get(course)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  let rendered = 0
  const card = (item: FlagshipItem, variant: 'rail' | 'row') => (
    <MenuItemCard
      key={item.item}
      item={item}
      qty={qtyOf(cart, item.item)}
      currency={currency}
      showImage={showImages}
      variant={variant}
      priority={rendered++ < PRIORITY_CARDS}
      onOpen={open}
      onAdd={add}
    />
  )

  return (
    <div className="hp-menu min-h-screen bg-background text-foreground" dir={dir} lang={locale} data-testid="flagship-menu">
      <header
        className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur"
        style={{ paddingBlockStart: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="hp-menu__inner flex items-center gap-3 py-3">
          <div className="min-w-0 flex-1 leading-tight">
            <h1 className="truncate text-lg font-semibold">{props.title}</h1>
            {props.subtitle && <p className="truncate text-xs text-muted-foreground">{props.subtitle}</p>}
          </div>
          {props.onStartOver && (
            <button type="button" onClick={props.onStartOver} className="rounded-full border px-3 py-2 text-xs font-medium text-muted-foreground">
              {t('web.menu.startOver')}
            </button>
          )}
        </div>
        <div className="hp-menu__inner pb-3">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex h-12 w-full items-center gap-2 rounded-xl border bg-muted/40 px-4 text-start text-base text-muted-foreground"
            aria-label={t('web.menu.searchOpen')}
          >
            <span aria-hidden="true">⌕</span>
            <span className="truncate">{t('ordering.menu.searchHintV2')}</span>
          </button>
        </div>
        {sections.length > 1 && (
          <nav className="hp-menu__inner pb-3" aria-label={t('web.menu.categories')}>
            <div className="hp-tabs">
              {sections.map((s) => (
                <button
                  key={s.course}
                  type="button"
                  onClick={() => jumpTo(s.course)}
                  aria-current={active === s.course ? 'true' : undefined}
                  className={`shrink-0 rounded-full border px-4 py-2 text-sm font-medium transition-colors ${
                    active === s.course ? 'border-primary bg-primary text-primary-foreground' : 'bg-background'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </nav>
        )}
      </header>

      <main className="hp-menu__inner space-y-8 pt-4">
        {props.error && <div className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{props.error}</div>}
        {props.orderSoFar}

        {props.loading ? (
          <div className="hp-menu__grid" aria-busy="true" aria-label={t('ordering.loading.menu')}>
            {Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <div key={i} className="hp-skeleton h-28 rounded-2xl" />
            ))}
          </div>
        ) : (
          <>
            {rails.map((rail) => (
              <section key={rail.id} aria-labelledby={`rail-${rail.id}`} className="hp-fade">
                <h2 id={`rail-${rail.id}`} className="mb-3 text-xl font-semibold">
                  {t(rail.titleKey)}
                </h2>
                <div className="hp-rail">{rail.items.map((item) => card(item, 'rail'))}</div>
              </section>
            ))}
            {sections.map((s) => (
              <section
                key={s.course}
                aria-labelledby={`sec-${s.course}`}
                ref={(el) => {
                  if (el) sectionRefs.current.set(s.course, el)
                  else sectionRefs.current.delete(s.course)
                }}
                style={{ scrollMarginTop: '10rem' }}
              >
                <h2 id={`sec-${s.course}`} className="mb-3 text-xl font-semibold">
                  {s.label}
                </h2>
                <div className="hp-menu__grid">{s.items.map((item) => card(item, 'row'))}</div>
              </section>
            ))}
          </>
        )}
      </main>

      {cartCount > 0 && (
        <div className="hp-cartbar">
          <div className="mx-auto flex max-w-xl items-center gap-2 rounded-2xl bg-primary p-2 text-primary-foreground shadow-lg">
            <button
              type="button"
              onClick={() => setPeekOpen(true)}
              className="flex flex-1 items-center gap-3 rounded-xl px-3 py-2 text-start"
              aria-label={t('web.menu.cartPeek')}
            >
              <span key={cartCount} className="hp-bump hp-num flex h-8 min-w-8 items-center justify-center rounded-full bg-primary-foreground/20 px-2 text-sm font-semibold">
                {cartCount}
              </span>
              <span className="hp-num text-sm font-medium">{formatMoney(cartTotal, currency)}</span>
            </button>
            <button type="button" onClick={props.onViewCart} className="hp-press rounded-xl bg-primary-foreground px-5 py-3 text-sm font-semibold text-primary">
              {t('ordering.cart.view')}
            </button>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        {sheetItem && (
          <ItemSheet
            item={sheetItem}
            currency={currency}
            showImage={showImages}
            canCustomise={props.detailEnabled}
            onClose={() => setSheetItem(null)}
            onCustomise={(item) => {
              setSheetItem(null)
              props.onOpenDetail(item.item)
            }}
            onAdd={(item, qty) => {
              for (let i = 0; i < qty; i++) onAdd(item)
              setSheetItem(null)
            }}
          />
        )}
        {searchOpen && (
          <SearchScreen
            menu={menu}
            cart={cart}
            currency={currency}
            showImage={showImages}
            onOpen={open}
            onAdd={add}
            onClose={() => setSearchOpen(false)}
          />
        )}
        {peekOpen && (
          <CartPeek
            lines={cartLines}
            total={cartTotal}
            priceFinal={props.priceFinal}
            currency={currency}
            onIncrement={(line) => onAdd(line.item, { variant: line.variant, addons: line.addons, comment: line.comment })}
            onDecrement={(line) => props.onDecrement(line.key ?? line.item.item)}
            onViewCart={() => {
              setPeekOpen(false)
              props.onViewCart()
            }}
            onClose={() => setPeekOpen(false)}
          />
        )}
      </Suspense>
    </div>
  )
}
