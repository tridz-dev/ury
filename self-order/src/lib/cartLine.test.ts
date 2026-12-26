import { describe, expect, it } from 'vitest'
import type { MenuItem } from './api'
import { dishesOnly, formatMoney, lineKey, priceLine, shortOptionName } from './cartLine'

const mk = (item: string, rate: number): MenuItem => ({ item, item_name: item, rate, item_image: null }) as MenuItem
const menu = [mk('Biryani', 36), mk('Biryani (Half)', 24), mk('Raita', 5), mk('Egg', 4)]

describe('priceLine', () => {
  it('uses the base rate without options', () => {
    expect(priceLine({ item: menu[0] }, menu)).toEqual({ unitPrice: 36, optionNames: [] })
  })
  it('replaces the rate with the variant and adds add-ons', () => {
    expect(priceLine({ item: menu[0], variant: 'Biryani (Half)', addons: ['Raita', 'Egg'] }, menu)).toEqual({
      unitPrice: 33,
      optionNames: ['Half', 'Raita', 'Egg'],
    })
  })
  it('keeps unknown option codes as names', () => {
    expect(priceLine({ item: menu[0], addons: ['Gone'] }, menu)).toEqual({ unitPrice: 36, optionNames: ['Gone'] })
  })
})

describe('shortOptionName / formatMoney', () => {
  it('strips the parent name', () => {
    expect(shortOptionName('Soda', 'Soda (Sweet)')).toBe('Sweet')
    expect(shortOptionName('Soda', 'Water')).toBe('Water')
  })
  it('formats with and without currency', () => {
    expect(formatMoney(36, 'AED')).toBe('36 AED')
    expect(formatMoney(0.1 + 0.2, null)).toBe('0.3')
  })
})

describe('lineKey / dishesOnly', () => {
  it('keys a line by item, variant and add-ons, in any add-on order', () => {
    expect(lineKey('Biryani')).toBe('Biryani')
    expect(lineKey('Biryani', 'Biryani (Half)', ['Raita', 'Egg'])).toBe(lineKey('Biryani', 'Biryani (Half)', ['Egg', 'Raita']))
    expect(lineKey('Biryani', 'Biryani (Half)')).not.toBe(lineKey('Biryani', 'Biryani (Family)'))
    expect(lineKey('Biryani', null, ['Raita'])).not.toBe(lineKey('Biryani'))
  })

  it('leaves out items flagged as options of another item', () => {
    const items = [{ ...mk('Biryani', 36) }, { ...mk('Raita', 5), option_only: 1 }, { ...mk('Tea', 2), option_only: 0 }]
    expect(dishesOnly(items).map((m) => m.item)).toEqual(['Biryani', 'Tea'])
  })
})
