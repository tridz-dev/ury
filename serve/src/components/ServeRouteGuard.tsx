import React, { useCallback, useEffect, useState } from 'react'
import { Spinner } from '@ury/ui'
import { useCaptainContext } from '../hooks/useCaptainContext'
import { validatePOSClose } from '../lib/pos-opening-api'
import { t } from '../i18n'
import { PageMessage } from './PageMessage'
import { ServiceRequestsProvider } from './ServiceRequests'
import { OpeningChecklist } from '../operations'

interface Props {
  children: React.ReactNode
}

/** Only an explicit Success string admits Serve. Anything else fails closed. */
export function isSuccessfulPOSCloseMessage(message: unknown): boolean {
  return message === 'Success'
}

const ServeRouteGuard: React.FC<Props> = ({ children }) => {
  const { capabilities, openingState, branch, context, isLoading, error, refetch } =
    useCaptainContext()
  const [dailyCloseOk, setDailyCloseOk] = useState<boolean | null>(null)
  /** 'open' = the server says the last shift was not closed; 'unknown' = it could not be checked. */
  const [closeFailure, setCloseFailure] = useState<'open' | 'unknown'>('unknown')
  const [checklistDone, setChecklistDone] = useState(false)
  const [checkingClose, setCheckingClose] = useState(false)

  const profileName = context?.pos_profile?.name ?? null
  const userName = context?.user ?? null

  // Re-run opening checklist when session identity or POS profile changes.
  useEffect(() => {
    setChecklistDone(false)
  }, [userName, profileName])

  const runCloseValidation = useCallback(async () => {
    if (!profileName) return
    setCheckingClose(true)
    setDailyCloseOk(null)
    try {
      const res = await validatePOSClose(profileName)
      const ok = isSuccessfulPOSCloseMessage(res?.message)
      setDailyCloseOk(ok)
      setCloseFailure(res?.message === 'Failed' ? 'open' : 'unknown')
    } catch (err) {
      console.error('Could not check the last shift', err)
      setDailyCloseOk(false)
      setCloseFailure('unknown')
    } finally {
      setCheckingClose(false)
    }
  }, [profileName])

  useEffect(() => {
    if (!isLoading && !error && profileName) void runCloseValidation()
  }, [isLoading, error, profileName, runCloseValidation])

  if (isLoading || checkingClose || (profileName && dailyCloseOk === null)) {
    return (
      <div className="min-h-dvh">
        <Spinner message={t('serve.checking_access')} />
      </div>
    )
  }

  const retry = { label: t('common.retry'), onClick: () => void refetch() }

  if (error) return <PageMessage title={t('serve.load_failed')} text={error} action={retry} />

  if (!profileName || !userName) {
    return <PageMessage title={t('serve.load_failed')} text={t('serve.no_profile')} action={retry} />
  }

  if (openingState == null) {
    return (
      <PageMessage title={t('serve.pos_state_unknown')} text={t('common.load_failed_help')} action={retry} />
    )
  }

  if (!capabilities?.canTakeTableOrders) {
    return <PageMessage title={t('serve.not_permitted')} text={t('serve.not_permitted_tables')} />
  }

  // Opening checklist BEFORE the pos_open / daily-close blocks: the role
  // hierarchy (RM -> Cashier -> Order Taker) is part of the opening sequence
  // itself -- the POS Opening Entry is only ready once every step is
  // submitted -- so the user's own checklist must be collectible here while
  // the POS is still closed. Placed after the capability check so users
  // without table-order permission still get "Not permitted" first.
  if (!checklistDone) {
    return (
      <OpeningChecklist
        user={userName}
        posProfile={profileName}
        branch={branch ?? undefined}
        onReady={() => setChecklistDone(true)}
      />
    )
  }

  if (openingState.pos_open === false) {
    return (
      <PageMessage
        title={t('serve.pos_not_open')}
        text={t('serve.pos_not_open_help')}
        action={{ label: t('common.recheck'), onClick: () => void refetch() }}
      />
    )
  }

  if (dailyCloseOk !== true) {
    return (
      <PageMessage
        title={closeFailure === 'open' ? t('serve.close_required') : t('serve.close_unknown')}
        text={closeFailure === 'open' ? t('serve.close_required_help') : t('common.load_failed_help')}
        action={{ label: t('common.recheck'), onClick: () => void runCloseValidation() }}
      />
    )
  }

  return <ServiceRequestsProvider branch={branch}>{children}</ServiceRequestsProvider>
}

export default ServeRouteGuard
