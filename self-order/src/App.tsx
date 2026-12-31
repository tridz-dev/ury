import { DeviceReopenContext, DeviceRestartContext, openDeviceSession, useDeviceBootstrap } from './hooks/useDeviceBootstrap'
import { lazy, Suspense, type ComponentType } from 'react'
import MobileQRLayout from './layouts/MobileQRLayout'
import type { OrderingContext, OrderingLayout } from './lib/api'
import { pageLocale, translate } from './i18n'

// QR/mobile is the critical path and stays in the entry chunk; device
// layouts (tablet, kiosks) load on demand in their own chunks.
type LayoutComponent = ComponentType<{ initialContext?: OrderingContext }>
const TabletLayout = lazy(() => import('./layouts/TabletLayout'))
const LandscapeKioskLayout = lazy(() => import('./layouts/LandscapeKioskLayout'))
const PortraitKioskLayout = lazy(() => import('./layouts/PortraitKioskLayout'))
const KioskGate = lazy(() => import('./layouts/shared/KioskGate'))

const LAYOUTS: Record<OrderingLayout, LayoutComponent> = {
  Mobile: MobileQRLayout,
  Tablet: TabletLayout as LayoutComponent,
  'Landscape Kiosk': LandscapeKioskLayout as LayoutComponent,
  'Portrait Kiosk': PortraitKioskLayout as LayoutComponent,
}

const starting = (
  <div className="flex min-h-screen items-center justify-center text-muted-foreground">Starting up…</div>
)

const KIOSK_LAYOUTS = new Set<OrderingLayout>(['Landscape Kiosk', 'Portrait Kiosk'])

/**
 * Layout-shell selector. A provisioned device (kiosk/tablet, resolved via
 * useDeviceBootstrap from a stored device credential) picks its layout from
 * the server-returned `deviceContext.layout` — never a client guess — and
 * skips straight to it with an already-resolved context, so it never
 * re-bootstraps via QR token. Anything else (no stored device credential —
 * the QR/mobile case) falls through to MobileQRLayout, which does its own
 * token/session bootstrap via useOrderingSession().
 */
function App() {
  const { isDevice, deviceContext, resumed, deviceLoading, deviceError, restart, renew } = useDeviceBootstrap()

  if (isDevice) {
    if (deviceLoading) return starting
    if (deviceError || !deviceContext) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center text-destructive">
          <p>{deviceError ?? 'This device could not be started. Please contact staff.'}</p>
          <button type="button" className="rounded-md border px-4 py-3 font-medium text-foreground" onClick={restart}>
            {translate(pageLocale(), 'ordering.error.retry')}
          </button>
        </div>
      )
    }
    const Layout = LAYOUTS[deviceContext.layout] ?? MobileQRLayout
    const screen = <Layout initialContext={deviceContext} />
    // Kiosk layouts start with the service-mode / member steps (W01), except
    // to show an order that was sent just before a reload, or when the steps
    // were done on a session that had to be renewed.
    return (
      // Keyed by session: the next guest gets the welcome steps and an empty
      // cart, with nothing left of the guest before.
      <DeviceRestartContext.Provider key={deviceContext.session} value={restart}>
      <DeviceReopenContext.Provider value={openDeviceSession}>
      <Suspense fallback={starting}>
        {KIOSK_LAYOUTS.has(deviceContext.layout) && !resumed ? <KioskGate context={deviceContext} renew={renew}>{screen}</KioskGate> : screen}
      </Suspense>
      </DeviceReopenContext.Provider>
      </DeviceRestartContext.Provider>
    )
  }

  return <MobileQRLayout />
}

export default App
