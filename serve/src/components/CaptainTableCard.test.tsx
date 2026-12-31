import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import CaptainTableCard from './CaptainTableCard'
import type { Table } from '../lib/table-api'

vi.mock('@ury/core', () => ({
  formatCurrency: (n: number) => `₹${n}`,
}))

const table: Table = {
  name: 'T12',
  occupied: 1,
  latest_invoice_time: new Date(Date.now() - 5 * 60_000).toISOString(),
  is_take_away: 0,
  restaurant_room: 'Hall A',
  table_shape: 'Square',
  no_of_seats: 4,
}

const freeTable: Table = {
  ...table,
  name: 'T1',
  occupied: 0,
  latest_invoice_time: null,
}

describe('CaptainTableCard', () => {
  it('renders a large touch target with readable table identity', () => {
    render(
      <CaptainTableCard
        table={table}
        ownership="mine"
        order={{
          invoiceName: 'INV',
          waiter: 'captain1',
          payable: 250,
          paidOnline: 0,
          invoicePrinted: false,
        }}
        onTap={() => undefined}
      />
    )

    const card = screen.getByRole('button', { name: /T12/i })
    expect(card.className).toMatch(/min-h-\[4\.5rem\]/)
    expect(screen.getByText('T12').className).toMatch(/text-xl/)
    expect(screen.getByText('₹250').className).toMatch(/text-lg/)
  })

  it('keeps a long table name fully visible outside the badge and print-error row', () => {
    render(
      <CaptainTableCard
        table={{
          ...table,
          name: 'Takeaway Counter 12',
          latest_invoice_time: new Date(Date.now() - 30 * 60_000).toISOString(),
        }}
        ownership="mine"
        order={{
          invoiceName: 'INV',
          waiter: 'captain1',
          payable: 250,
          paidOnline: 0,
          invoicePrinted: false,
        }}
        onTap={() => undefined}
        attentionThresholdMinutes={15}
        printError="Printer offline"
        menuOpen
        onMenuOpenChange={() => undefined}
        onMerge={() => undefined}
      />
    )

    const name = screen.getByText('Takeaway Counter 12')
    expect(name.className).not.toMatch(/truncate/)
    expect(name.className).toMatch(/break-words/)

    const nameRow = name.parentElement as HTMLElement
    expect(nameRow.contains(screen.getByText('Needs attention'))).toBe(false)
    expect(nameRow.contains(screen.getByText('Bill did not print: Printer offline'))).toBe(false)
  })

  it('shows merge partners and owner for other-captain occupancy', () => {
    render(
      <CaptainTableCard
        table={table}
        ownership="other"
        ownerName="Sam Waiter"
        mergePartners={['T13']}
        order={{
          invoiceName: 'INV',
          waiter: 'sam',
          payable: 90,
          paidOnline: 0,
          invoicePrinted: false,
        }}
        onTap={() => undefined}
      />
    )

    expect(screen.getByText('With T13')).toBeInTheDocument()
    expect(screen.getByText('5 min · Sam Waiter')).toBeInTheDocument()
  })

  it('shows only the name and the seats on a free table', () => {
    render(<CaptainTableCard table={freeTable} ownership="free" onTap={() => undefined} />)
    const card = screen.getByRole('button', { name: 'T1, Free' })
    expect(card).toHaveTextContent(/^T14 seats$/)
    expect(card.className).toMatch(/bg-card/)
  })

  it('exposes transfer actions in the menu for an occupied table', async () => {
    const user = userEvent.setup()
    const onTransferTable = vi.fn()
    const onTransferCaptain = vi.fn()
    const onMenuOpenChange = vi.fn()

    render(
      <CaptainTableCard
        table={table}
        ownership="mine"
        order={{
          invoiceName: 'INV',
          waiter: 'captain1',
          payable: 250,
          paidOnline: 0,
          invoicePrinted: false,
        }}
        onTap={() => undefined}
        menuOpen
        onMenuOpenChange={onMenuOpenChange}
        onMerge={() => undefined}
        onTransferTable={onTransferTable}
        onTransferCaptain={onTransferCaptain}
        showCaptainTransfer
      />
    )

    expect(screen.getByRole('button', { name: 'Move to another table' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Give to another captain' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Move to another table' }))
    expect(onTransferTable).toHaveBeenCalled()
  })

  it('hides captain transfer without the capability', () => {
    render(
      <CaptainTableCard
        table={table}
        ownership="mine"
        order={{
          invoiceName: 'INV',
          waiter: 'captain1',
          payable: 250,
          paidOnline: 0,
          invoicePrinted: false,
        }}
        onTap={() => undefined}
        menuOpen
        onMenuOpenChange={() => undefined}
        onMerge={() => undefined}
        onTransferTable={() => undefined}
        onTransferCaptain={() => undefined}
        showCaptainTransfer={false}
      />
    )

    expect(screen.getByRole('button', { name: 'Move to another table' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Give to another captain' })).not.toBeInTheDocument()
  })
})

describe('CaptainTableCard attention badge', () => {
  /** Fixed local wall-clock anchor: 2026-12-01 12:00:00 in the running timezone. */
  const NOW = new Date(2026, 11, 1, 12, 0, 0).getTime()

  const occupiedTable = (latestInvoiceTime: string | null): Table => ({
    name: 'T12',
    occupied: 1,
    latest_invoice_time: latestInvoiceTime,
    is_take_away: 0,
    restaurant_room: 'Hall A',
    table_shape: 'Square',
    no_of_seats: 4,
  })

  const renderCard = (props: {
    table: Table
    attentionThresholdMinutes?: number | null
    invoicePrinted?: boolean
  }) =>
    render(
      <CaptainTableCard
        table={props.table}
        ownership="mine"
        order={{
          invoiceName: 'INV',
          waiter: 'captain1',
          payable: 250,
          paidOnline: 0,
          invoicePrinted: props.invoicePrinted ?? false,
        }}
        onTap={() => undefined}
        attentionThresholdMinutes={props.attentionThresholdMinutes}
        serverNowMs={NOW}
      />
    )

  it('shows the badge when an occupied table is open longer than the threshold', () => {
    renderCard({ table: occupiedTable('11:30:00'), attentionThresholdMinutes: 15 })

    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    expect(screen.getByText('30 min · You')).toBeInTheDocument()
  })

  it('shows the badge at exactly the threshold', () => {
    renderCard({ table: occupiedTable('11:45:00'), attentionThresholdMinutes: 15 })

    expect(screen.getByText('Needs attention')).toBeInTheDocument()
  })

  it('hides the badge while the table is under the threshold', () => {
    renderCard({ table: occupiedTable('11:50:00'), attentionThresholdMinutes: 15 })

    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument()
  })

  it('hides the badge without a positive threshold', () => {
    for (const attentionThresholdMinutes of [null, 0, undefined]) {
      const { unmount } = renderCard({
        table: occupiedTable('10:00:00'),
        attentionThresholdMinutes,
      })
      expect(screen.queryByText('Needs attention')).not.toBeInTheDocument()
      unmount()
    }
  })

  it('hides the badge when the table time is missing or unparseable', () => {
    for (const latestInvoiceTime of [null, '']) {
      const { unmount } = renderCard({ table: occupiedTable(latestInvoiceTime), attentionThresholdMinutes: 15 })
      expect(screen.queryByText('Needs attention')).not.toBeInTheDocument()
      unmount()
    }
  })

  it('never flags free tables, even with an old invoice time', () => {
    renderCard({
      table: { ...occupiedTable('09:00:00'), occupied: 0 },
      attentionThresholdMinutes: 15,
    })

    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument()
  })

  it('still flags billed tables past the threshold (no billed-status exclusion)', () => {
    renderCard({ table: occupiedTable('11:30:00'), attentionThresholdMinutes: 15, invoicePrinted: true })

    expect(screen.getByText('Needs attention')).toBeInTheDocument()
  })

  it('does not recolor the card when the badge shows', () => {
    renderCard({ table: occupiedTable('11:30:00'), attentionThresholdMinutes: 15 })

    const card = screen.getByRole('button', { name: /T12/i })
    expect(card.className).toMatch(/bg-warning-tint/)
    expect(card.className).not.toMatch(/bg-destructive/)
  })

  it.each([
    [184, '₹20left to pay', 'Part paid online'],
    [204, '₹0', 'Paid online'],
    [240, '₹36to refund', 'Paid online'],
    [null, '₹204', 'Online payment not checked'],
  ])('shows what is still due when %s was paid online', (paidOnline, amount, text) => {
    render(
      <CaptainTableCard
        table={table}
        ownership="mine"
        order={{ invoiceName: 'INV', waiter: 'captain1', payable: 204, paidOnline, invoicePrinted: false }}
        onTap={() => undefined}
      />
    )
    expect(screen.getByRole('button', { name: /T12/ })).toHaveTextContent(`T12${amount}5 min · You${text}`)
  })
})
