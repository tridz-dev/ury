import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../i18n'
import MenuHome, { type MenuHomeProps } from './MenuHome'
import { buildRails, buildSections, MENU_CONFIG, qtyOf, socialLine, type FlagshipItem } from './menuModel'
import { normalize, parseQuery, searchMenu } from './searchIndex'

const dish = (code: string, extra: Partial<FlagshipItem> = {}): FlagshipItem => ({
  item: code,
  item_name: code,
  rate: 10,
  special_dish: 0,
  disabled: 0,
  item_image: null,
  course: 'Mains',
  course_label: 'Mains',
  ...extra,
})

describe('menuModel', () => {
  it('groups dishes by course and leaves options out', () => {
    const sections = buildSections(
      [dish('A'), dish('B', { course: 'Drinks', course_label: 'Drinks' }), dish('A (Large)', { option_only: 1 })],
      'Menu',
    )
    expect(sections.map((s) => [s.course, s.items.length])).toEqual([
      ['Mains', 1],
      ['Drinks', 1],
    ])
  })

  it('builds the popular rail only from real counts above the floor', () => {
    const few = [dish('A', { orders_7d: 40 }), dish('B', { orders_7d: 9 })]
    expect(buildRails(few).find((r) => r.id === 'popular')).toBeUndefined()
    const enough = [dish('A', { orders_7d: 6 }), dish('B', { orders_7d: 40 }), dish('C', { orders_7d: 9 }), dish('D', { orders_7d: 1 })]
    const popular = buildRails(enough).find((r) => r.id === 'popular')!
    expect(popular.items.map((i) => i.item)).toEqual(['B', 'C', 'A'])
  })

  it('never invents social proof', () => {
    expect(socialLine(dish('A'))).toBeNull()
    expect(socialLine(dish('A', { orders_7d: MENU_CONFIG.popularMinOrders - 1 }))).toBeNull()
    expect(socialLine(dish('A', { orders_7d: 12 }))).toEqual({ key: 'ordering.social.orderedWeek', count: 12 })
    expect(socialLine(dish('A', { orders_7d: 57 }))).toEqual({ key: 'ordering.social.orderedWeekPlus', count: 50 })
  })

  it('chef picks skip sold-out dishes', () => {
    const rails = buildRails([dish('A', { special_dish: 1 }), dish('B', { special_dish: 1, disabled: 1 })])
    expect(rails.find((r) => r.id === 'chef')!.items.map((i) => i.item)).toEqual(['A'])
  })

  it('sums quantity across lines of one item', () => {
    const a = dish('A')
    expect(qtyOf({ A: { item: a, qty: 2 }, 'A|v:L': { item: a, qty: 1 } }, 'A')).toBe(3)
  })
})

describe('searchIndex', () => {
  const menu = [
    dish('LATTE', { item_name: 'Spanish Latte', rate: 18 }),
    dish('CAKE', { item_name: 'Pistachio Cake', rate: 26 }),
    dish('KARAK', { item_name: 'شاي كرك', rate: 6 }),
  ]

  it('parses "under N" in English and Arabic', () => {
    expect(parseQuery('latte under 20')).toEqual({ words: ['latte'], maxPrice: 20 })
    expect(parseQuery('أقل من 20').maxPrice).toBe(20)
  })

  it('filters by price and words', () => {
    expect(searchMenu(menu, 'under 20').map((m) => m.item)).toEqual(['KARAK', 'LATTE'])
    expect(searchMenu(menu, 'pist').map((m) => m.item)).toEqual(['CAKE'])
    expect(searchMenu(menu, '')).toEqual([])
  })

  it('matches Arabic without diacritics', () => {
    expect(normalize('شَاي')).toBe('شاي')
    expect(searchMenu(menu, 'شاي').map((m) => m.item)).toEqual(['KARAK'])
  })
})

function renderHome(over: Partial<MenuHomeProps> = {}, locale: 'en' | 'ar' = 'en') {
  const props: MenuHomeProps = {
    menu: [dish('LATTE', { item_name: 'Spanish Latte' }), dish('TEA', { item_name: 'Karak', course: 'Drinks', course_label: 'Drinks' })],
    cart: {},
    cartLines: [],
    cartCount: 0,
    cartTotal: 0,
    currency: 'AED',
    title: 'Table 5',
    showImages: false,
    detailEnabled: false,
    onAdd: vi.fn(),
    onDecrement: vi.fn(),
    onOpenDetail: vi.fn(),
    onViewCart: vi.fn(),
    ...over,
  }
  render(
    <I18nProvider locale={locale}>
      <MenuHome {...props} />
    </I18nProvider>,
  )
  return props
}

describe('MenuHome', () => {
  it('renders sections and section tabs', () => {
    renderHome()
    expect(screen.getByText('Table 5')).toBeInTheDocument()
    expect(screen.getByRole('navigation')).toBeInTheDocument()
    expect(screen.getByTestId('menu-card-LATTE')).toBeInTheDocument()
  })

  it('adds from the card without opening the sheet', () => {
    const props = renderHome()
    fireEvent.click(screen.getByRole('button', { name: 'Add Spanish Latte' }))
    expect(props.onAdd).toHaveBeenCalledWith(expect.objectContaining({ item: 'LATTE' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the item sheet and adds the chosen quantity', async () => {
    const props = renderHome()
    fireEvent.click(screen.getByTestId('menu-card-LATTE'))
    const more = await screen.findByRole('button', { name: 'One more' })
    fireEvent.click(more)
    expect(screen.getByTestId('sheet-qty')).toHaveTextContent('2')
    fireEvent.click(screen.getByRole('button', { name: /Add · 20 AED/ }))
    expect(props.onAdd).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows skeletons while loading', () => {
    renderHome({ loading: true })
    expect(screen.getByLabelText('Setting the table…')).toHaveAttribute('aria-busy', 'true')
  })

  it('shows the cart bar and opens the cart peek', async () => {
    const latte = dish('LATTE', { item_name: 'Spanish Latte' })
    const props = renderHome({
      cart: { LATTE: { item: latte, qty: 2 } },
      cartLines: [{ item: latte, qty: 2, key: 'LATTE' }],
      cartCount: 2,
      cartTotal: 20,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Your order' }))
    expect(await screen.findByTestId('peek-line-LATTE')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'View cart · 20 AED' }))
    expect(props.onViewCart).toHaveBeenCalled()
  })

  it('searches with the full-screen search', async () => {
    renderHome()
    fireEvent.click(screen.getByRole('button', { name: 'Search the menu' }))
    const input = await screen.findByRole('searchbox')
    fireEvent.change(input, { target: { value: 'karak' } })
    await waitFor(() => expect(screen.getAllByTestId('menu-card-TEA').length).toBeGreaterThan(1))
    fireEvent.change(input, { target: { value: 'zzz' } })
    expect(await screen.findByText('No match for "zzz"')).toBeInTheDocument()
  })

  it('renders right to left in Arabic', () => {
    renderHome({}, 'ar')
    expect(screen.getByTestId('flagship-menu')).toHaveAttribute('dir', 'rtl')
    expect(screen.getByRole('button', { name: 'ابحث في القائمة' })).toBeInTheDocument()
  })
})
