import { useEffect, useState } from 'react'
import { loadWaSession, WA_READONLY_OTP } from '../../lib/waLink'
import { useI18n } from '../../i18n'
import type { VerifiedAccount } from './AccountGate'
import MyOrdersScreen from './MyOrdersScreen'

interface Props {
  /** The order the WhatsApp link named: shown first and marked. */
  orderRef: string
  /**
   * Leave this screen. `taken` true: the member is done with the link (go on to order, the destination is not reopened). False: there is
   * no link session (expired or signed out), so the normal flow runs and asks for the code on the destination after the portal steps.
   */
  onDone: (taken: boolean) => void
}

const noReorder = () => ({ cart: {}, added: 0, unavailable: [] })

/**
 * An order link (?order= / ?receipt=) opened before a branch or service mode is chosen. Reading your own order needs neither, so it is
 * shown straight away, read-only, instead of the branch and mode pickers.
 */
function LinkOrderScreen({ orderRef, onDone }: Props) {
  const { t, dir, locale } = useI18n()
  const [account, setAccount] = useState<VerifiedAccount | null | undefined>(undefined)

  useEffect(() => {
    let live = true
    loadWaSession().then((v) => {
      if (live) setAccount(v ? { phone: v.phone, token: v.token } : null)
    })
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (account === null) onDone(false)
  }, [account, onDone])

  return (
    <div className="flex min-h-screen flex-col" dir={dir} lang={locale} data-testid="link-order-screen">
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b bg-background/95 px-4 py-3 backdrop-blur">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{t('checkout.my_orders')}</h1>
        <button onClick={() => onDone(true)} className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">
          {t('account.startOrder')}
        </button>
      </header>
      <main className="mx-4 mt-4 pb-10">
        {account ? (
          <MyOrdersScreen
            otp={WA_READONLY_OTP}
            verified={account}
            highlight={orderRef}
            onExpired={() => onDone(false)}
            onReorder={noReorder}
            onViewCart={() => onDone(true)}
          />
        ) : (
          <p className="p-4 text-center text-sm text-muted-foreground" role="status" data-testid="account-restoring">
            {t('account.restoring')}
          </p>
        )}
      </main>
    </div>
  )
}

export default LinkOrderScreen
