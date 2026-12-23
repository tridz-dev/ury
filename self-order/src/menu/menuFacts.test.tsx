import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../i18n'
import type { MenuItem, OrderingContext } from '../lib/api'
import CartPeek from './CartPeek'
import { fetchMenuFacts, mergeMenuFacts, type MenuFacts } from './menuFacts'
import { repeatIn100 } from './menuModel'
import { useMenuFacts } from './useMenuFacts'

const biryani: MenuItem = {
  item: 'B', item_name: 'Biryani', rate: 36, special_dish: 0, disabled: 0, item_image: null, course: null, course_label: null,
}
const facts: MenuFacts = {
  price_final: true,
  items: [{
    item_code: 'B', description: 'Layered', description_i18n: { en: 'Layered', ar: 'طبقات' },
    facts: { prep_min: 20 }, merch: { orders_7d: 12, repeat_rate_60d: 0.41, repeat_sample: 52 },
  }],
}
const respond = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body }) as Response)

describe('menu facts', () => {
  it('asks for the session menu and never throws', async () => {
    const ok = respond({ message: facts })
    expect(await fetchMenuFacts('app.menu.get', 's1', ok)).toEqual(facts)
    expect(ok).toHaveBeenCalledWith('/api/method/app.menu.get', { headers: { 'X-Ury-Session': 's1' } })
    expect(await fetchMenuFacts('app.menu.get', 's1', respond({}, false))).toBeNull()
    expect(await fetchMenuFacts('app.menu.get', 's1', vi.fn(async () => { throw new Error('offline') }))).toBeNull()
    const never = respond({})
    expect(await fetchMenuFacts('../evil', 's1', never)).toBeNull()
    expect(never).not.toHaveBeenCalled()
  })

  it('decorates by item code and leaves price and unknown items alone', () => {
    const other = { ...biryani, item: 'X' }
    const [b, x] = mergeMenuFacts([biryani, other], facts, 'ar')
    expect(b).toMatchObject({ rate: 36, description: 'طبقات', prep_minutes: 20, orders_7d: 12 })
    expect(x).toBe(other)
    expect(mergeMenuFacts([biryani], facts, 'en', false)[0].description).toBeUndefined()
    expect(mergeMenuFacts([biryani], null, 'en')).toEqual([biryani])
  })

  it('states a repeat rate only on an honest sample', () => {
    expect(repeatIn100({ ...biryani, repeat_rate_60d: 0.41, repeat_sample: 30 })).toBe(41)
    expect(repeatIn100({ ...biryani, repeat_rate_60d: 0.41, repeat_sample: 29 })).toBeNull()
    expect(repeatIn100(biryani)).toBeNull()
  })

  it('shows the plain menu first, then the facts', async () => {
    vi.stubGlobal('fetch', respond({ message: facts }))
    const context = { session: 's1', portal: { menu_facts: 'app.menu.get' }, capabilities: {} } as unknown as OrderingContext
    const menu = [biryani]
    function Probe() {
      const m = useMenuFacts(menu, context, 'en')
      return <p>{`${m.menu[0].description ?? 'plain'} ${m.priceFinal}`}</p>
    }
    render(<Probe />)
    expect(screen.getByText('plain false')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('Layered true')).toBeTruthy())
    vi.unstubAllGlobals()
  })

  it('says nothing is added only when the server says so', () => {
    const peek = (priceFinal?: boolean) => (
      <I18nProvider locale="en">
        <CartPeek lines={[{ key: 'B', item: biryani, qty: 1 }]} total={36} priceFinal={priceFinal}
          onIncrement={() => {}} onDecrement={() => {}} onViewCart={() => {}} onClose={() => {}} />
      </I18nProvider>
    )
    const { rerender } = render(peek())
    expect(screen.queryByText(/Nothing is added/)).toBeNull()
    rerender(peek(true))
    expect(screen.getByText(/Nothing is added/)).toBeTruthy()
  })
})
