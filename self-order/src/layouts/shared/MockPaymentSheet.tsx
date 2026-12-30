import type { MockOutcome } from '../../lib/onlinePayment'

export interface MockPaymentSheetProps {
  amount: string
  /** True for the "verify payment" challenge after Needs action. */
  challenge?: boolean
  onChoose: (outcome: MockOutcome) => void
}

/**
 * "Test payment" sheet of the mock provider (test environment only). It
 * plays the gateway's hosted checkout: each button ends the payment a
 * different way. Clearly labelled TEST; no money moves.
 */
function MockPaymentSheet({ amount, challenge = false, onChoose }: MockPaymentSheetProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mockpay-title"
        className="w-full max-w-sm rounded-t-2xl bg-background p-5 text-start shadow-xl sm:rounded-2xl"
        data-testid="mockpay-sheet"
      >
        <div className="flex items-center justify-between">
          <h2 id="mockpay-title" className="text-lg font-semibold">
            {challenge ? 'Verify payment' : 'Test payment'}
          </h2>
          <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">TEST</span>
        </div>
        <div className="mt-2 text-2xl font-bold" data-testid="mockpay-amount">{amount}</div>
        <p className="mt-1 text-sm text-muted-foreground">
          {challenge
            ? 'Your bank asks you to confirm this payment.'
            : 'No money moves. Choose how this test payment ends.'}
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            className="rounded-lg bg-primary px-4 py-3 font-medium text-primary-foreground"
            data-testid="mockpay-pay"
            onClick={() => onChoose('pay')}
          >
            {challenge ? 'Confirm' : `Pay ${amount}`}
          </button>
          <button
            type="button"
            className="rounded-lg border px-4 py-3 font-medium"
            data-testid="mockpay-fail"
            onClick={() => onChoose('fail')}
          >
            Fail
          </button>
          {!challenge && (
            <button
              type="button"
              className="rounded-lg border px-4 py-3 font-medium"
              data-testid="mockpay-action"
              onClick={() => onChoose('action')}
            >
              Needs action
            </button>
          )}
          <button
            type="button"
            className="px-4 py-2 text-sm text-muted-foreground"
            data-testid="mockpay-cancel"
            onClick={() => onChoose('cancel')}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

export default MockPaymentSheet
