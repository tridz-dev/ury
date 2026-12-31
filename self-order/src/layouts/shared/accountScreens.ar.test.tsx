import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const account = vi.hoisted(() => ({
  listMyOrders: vi.fn(),
  cancelMyOrder: vi.fn(),
  reorderPayload: vi.fn(),
  listAddresses: vi.fn(),
  saveAddress: vi.fn(),
  deleteAddress: vi.fn(),
}))
vi.mock('../../lib/account', () => account)
vi.mock('@ury/core', () => ({
  call: { post: vi.fn() },
  parseFrappeError: (e: unknown, f = '') => (e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : f),
}))

import type { VerificationController } from '../../hooks/useOtpVerification'
import { I18nProvider, translate } from '../../i18n'
import AccountGate from './AccountGate'
import CartPage from './CartPage'
import MyOrdersScreen from './MyOrdersScreen'
import SavedAddressesScreen from './SavedAddressesScreen'

const otp = {
  enabled: true, request: 'r', verify: 'v',
  account: { orders: 'o', reorder: 'ro', cancel: 'c', addresses: 'l', save_address: 's', delete_address: 'd' },
}
const verified = { phone: '+971550000001', token: 'TOK' }
const ar = (ui: ReactNode) => render(<I18nProvider locale="ar">{ui}</I18nProvider>)

/** English left on the page: text, labels and placeholders, apart from the data the test put there. */
function english(...data: string[]): string[] {
  const seen = [document.body.textContent ?? '']
  document.querySelectorAll('[aria-label], [placeholder]').forEach((el) =>
    seen.push(el.getAttribute('aria-label') ?? '', el.getAttribute('placeholder') ?? ''),
  )
  let text = seen.join('\n')
  for (const value of data) text = text.split(value).join('')
  return text.match(/[A-Za-z]{2,}/g) ?? []
}

function controller(over: Partial<VerificationController> = {}): VerificationController {
  return {
    enabled: true, required: false, codeLength: 6, status: 'idle', error: null, secondsLeft: 0,
    verified: null, tokenFor: () => null, sendCode: vi.fn(), submitCode: vi.fn(), reset: vi.fn(), expire: vi.fn(),
    ...over,
  }
}

describe('the cart and account screens in Arabic', () => {
  beforeEach(() => {
    localStorage.clear()
    Object.values(account).forEach((fn) => fn.mockReset())
  })

  it('cart', () => {
    const line = {
      item: { item: 'TEA', item_name: 'TEA', rate: 5, special_dish: 0 as const, disabled: 0 as const, item_image: null, course: null, course_label: null },
      qty: 3, comment: 'XX',
    }
    const props = { cartTotal: 15, currency: 'AED', itemNotesEnabled: true, onIncrement: vi.fn(), onDecrement: vi.fn(), onBack: vi.fn(), onCheckout: vi.fn() }
    const { container, unmount } = ar(<CartPage {...props} cartItems={[line]} cartCount={3} />)
    expect(container.firstElementChild).toHaveAttribute('dir', 'rtl')
    expect(screen.getByRole('button', { name: 'المتابعة إلى إتمام الطلب' })).toBeInTheDocument()
    expect(screen.getByText('3 أصناف')).toBeInTheDocument()
    expect(english('TEA', 'XX', 'AED')).toEqual([])
    unmount()
    ar(<CartPage {...props} cartItems={[]} cartCount={0} />)
    expect(screen.getByText('سلتك فارغة.')).toBeInTheDocument()
    expect(english('AED')).toEqual([])
  })

  it('my orders: list, cancel, reorder and a failed load', async () => {
    const row = { placed_at: '2026-12-21 14:03:11', total: 42, currency: 'AED' }
    account.listMyOrders.mockResolvedValue({
      orders: [
        // The server words the label in its own language, here English.
        { ...row, order: 'S-1', status: 'received', status_label: 'Received', order_type: 'Take Away', points_earned: null, can_cancel: true },
        { ...row, order: 'S-2', status: 'completed', status_label: 'Completed', order_type: 'Delivery', points_earned: 58, can_cancel: false },
      ],
    })
    account.reorderPayload.mockResolvedValue({ order: 'S-2', items: [], unavailable: [] })
    account.cancelMyOrder.mockResolvedValue({ cancelled: true })
    const user = userEvent.setup()
    const { unmount } = ar(
      <MyOrdersScreen
        otp={otp} verified={verified} onExpired={vi.fn()} onViewCart={vi.fn()}
        onReorder={() => ({ cart: {}, added: 2, unavailable: ['ZZ'] })}
      />,
    )
    const rows = await screen.findAllByTestId('order-row')
    expect(within(rows[0]).getByTestId('order-status')).toHaveTextContent('تم الاستلام')
    expect(within(rows[1]).getByTestId('order-status')).toHaveTextContent('مكتمل')
    expect(within(rows[1]).getByTestId('order-points')).toHaveTextContent('+58 نقطة')
    await user.click(within(rows[1]).getByRole('button', { name: 'اطلبه مرة أخرى' }))
    expect(await screen.findByText('أُضيف صنفان إلى سلتك.')).toBeInTheDocument()
    expect(english('AED', 'ZZ')).toEqual([])
    await user.click(within(rows[0]).getByRole('button', { name: 'إلغاء الطلب' }))
    expect(english('AED', 'ZZ')).toEqual([])
    await user.click(screen.getByRole('button', { name: 'نعم، ألغِ الطلب' }))
    expect(await screen.findByText('تم إلغاء طلبك.')).toBeInTheDocument()
    unmount()

    account.listMyOrders.mockRejectedValue(new TypeError('Failed to fetch'))
    ar(<MyOrdersScreen otp={otp} verified={verified} onExpired={vi.fn()} onViewCart={vi.fn()} onReorder={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('مشكلة في الاتصال')
    expect(english()).toEqual([])
  })

  it('saved addresses: list, delete question, form and its errors', async () => {
    account.listAddresses.mockResolvedValue({
      addresses: [
        { name: 'A1', address_label: null, area: 'QQ', address: 'WW', is_default: 1 },
        { name: 'A2', address_label: 'VV', area: 'QQ', address: 'WW', is_default: 0 },
      ],
    })
    const user = userEvent.setup()
    ar(<SavedAddressesScreen otp={otp} verified={verified} areas={[{ name: 'QQ', fee: 8 }]} onExpired={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'حذف' })).toHaveLength(2))
    await user.click(screen.getAllByRole('button', { name: 'حذف' })[1])
    expect(screen.getByText('هل تريد حذف هذا العنوان؟')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'أضف عنوانًا' }))
    await user.click(screen.getByRole('button', { name: 'حفظ العنوان' }))
    expect(screen.getByRole('alert')).toHaveTextContent('أدخل العنوان.')
    expect(english('QQ', 'WW', 'VV')).toEqual([])
  })

  it('phone check: before the code, with the code, and after it ran out', () => {
    const gate = (c: VerificationController) => (
      <I18nProvider locale="ar">
        <AccountGate title={translate('ar', 'checkout.my_orders')} onBack={vi.fn()} verification={c} defaultDialCode="971">
          {() => null}
        </AccountGate>
      </I18nProvider>
    )
    localStorage.setItem('ury_order_customer', JSON.stringify({ phone: '+971550000009' }))
    const { container, rerender } = render(gate(controller()))
    expect(container.firstElementChild).toHaveAttribute('dir', 'rtl')
    expect(screen.getByRole('button', { name: 'أرسل لي رمزًا' })).toBeInTheDocument()
    expect(english()).toEqual([])
    rerender(gate(controller({ status: 'code', secondsLeft: 20, error: 'That code is incorrect or has expired.' })))
    expect(screen.getByRole('alert')).toHaveTextContent('هذا الرمز غير صحيح أو انتهت صلاحيته.')
    expect(english()).toEqual([])
    rerender(gate(controller({ status: 'expired', error: 'Your phone verification has expired. Please verify again.' })))
    expect(screen.getByRole('alert')).toHaveTextContent('انتهت صلاحية')
    expect(english()).toEqual([])
  })
})
