import React, { useEffect, useState } from 'react'
import { useRootStore } from '../store/root-store'
import { Spinner } from '@ury/ui'
import { t } from '../i18n'
import { PageMessage } from './PageMessage'
import LoginScreen from './LoginScreen'

interface Props {
  children: React.ReactNode
}

const AuthGuard: React.FC<Props> = ({ children }) => {
  const {
    checkAuth,
    user,
    isLoading: authLoading,
    error: authError,
    fetchPosProfile,
    posProfile,
    isLoading: configLoading,
    error: configError,
    hasAccess,
    allowedRoles,
  } = useRootStore()

  const [isRechecking, setIsRechecking] = useState(false)

  useEffect(() => {
    checkAuth()
  }, [checkAuth])

  useEffect(() => {
    if (user) fetchPosProfile()
  }, [user, fetchPosProfile])

  if (authLoading || (user && configLoading) || isRechecking) {
    return (
      <div className="min-h-dvh">
        <Spinner message={t('serve.starting')} />
      </div>
    )
  }

  if (!user) {
    return <LoginScreen />
  }

  if (authError || configError) {
    return <PageMessage title={t('serve.not_permitted')} text={authError || configError} />
  }

  if (!posProfile) return <PageMessage title={t('serve.load_failed')} text={t('serve.no_profile')} />

  if (!hasAccess) {
    return (
      <PageMessage
        title={t('serve.access_title')}
        text={t('serve.access_help', { roles: allowedRoles.join(', ') })}
        action={{
          label: t('common.recheck'),
          onClick: async () => {
            setIsRechecking(true)
            try {
              await fetchPosProfile(true)
            } finally {
              setIsRechecking(false)
            }
          },
        }}
      />
    )
  }

  return <>{children}</>
}

export default AuthGuard
