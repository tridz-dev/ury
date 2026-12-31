import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { ToastProvider, Spinner } from '@ury/ui'
import { useEffect, type ReactNode } from 'react'
import { t } from './i18n'
import { PageMessage } from './components/PageMessage'
import AuthGuard from './components/AuthGuard'
import ServeRouteGuard from './components/ServeRouteGuard'
import PrintResultListener from './components/PrintResultListener'
import TablesPage from './pages/Tables'
import OrderPage from './pages/Order'
import { useServeStore } from './store/serve-store'

function AppBoot({ children }: { children: ReactNode }) {
  const initializeApp = useServeStore((s) => s.initializeApp)
  const isInitializing = useServeStore((s) => s.isInitializing)
  const error = useServeStore((s) => s.error)
  const posProfile = useServeStore((s) => s.posProfile)

  useEffect(() => {
    void initializeApp()
  }, [initializeApp])

  if (isInitializing) {
    return (
      <div className="min-h-dvh">
        <Spinner message={t('serve.starting')} />
      </div>
    )
  }

  if (error && !posProfile) {
    return (
      <PageMessage
        title={t('serve.start_failed')}
        text={error}
        action={{ label: t('common.retry'), onClick: () => void initializeApp() }}
      />
    )
  }

  return (
    <>
      <PrintResultListener />
      {children}
    </>
  )
}

export default function App() {
  return (
    <Router basename="/ury/serve">
      <ToastProvider />
      <AuthGuard>
        <ServeRouteGuard>
          <AppBoot>
              <Routes>
                <Route index element={<TablesPage />} />
                <Route path="/table/:table" element={<OrderPage />} />
                <Route path="/takeaway" element={<OrderPage />} />
                <Route path="/delivery" element={<OrderPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
          </AppBoot>
        </ServeRouteGuard>
      </AuthGuard>
    </Router>
  )
}
