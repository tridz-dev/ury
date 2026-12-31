import { useEffect, useState, type ReactNode } from 'react'
import { KioskFlow, type KioskStart } from '../../kiosk'
import type { KioskMemberApi, KioskModeRow } from '../../kiosk'
import type { RenewSession } from '../../hooks/useDeviceBootstrap'
import type { OrderingContext } from '../../lib/api'
import { kioskMemberApi } from '../../lib/kioskMember'
import { statusOf } from '../../lib/orderErrors'
import { getServiceModes, modeRows, setSessionServiceMode } from '../../lib/serviceModes'

interface KioskGateProps {
  context: OrderingContext
  children: ReactNode
  /** Opens a new session when this one ended while nobody was at the kiosk. */
  renew?: RenewSession
  api?: KioskMemberApi | null
  loadModes?: typeof getServiceModes
  bindMode?: typeof setSessionServiceMode
  onStart?: (start: KioskStart) => void
}

/**
 * Kiosk entry (W01): welcome -> Eat here / Take away (from the session's
 * service modes) -> tent -> member (only when an app provides a lookup), then binds the chosen mode to the device
 * session and shows the menu layout.
 */
function KioskGate({
  context,
  children,
  renew,
  api,
  loadModes = getServiceModes,
  bindMode = setSessionServiceMode,
  onStart,
}: KioskGateProps) {
  const [modes, setModes] = useState<KioskModeRow[] | null | undefined>(undefined)
  const [started, setStarted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [memberApi] = useState(() => api ?? kioskMemberApi(context.portal?.member))

  useEffect(() => {
    let live = true
    loadModes({ session: context.session })
      .then((res) => live && setModes(modeRows(res)))
      .catch(() => live && setModes(null))
    return () => {
      live = false
    }
  }, [context.session, loadModes])

  if (started) return <>{children}</>
  if (modes === undefined) {
    return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Starting up…</div>
  }

  async function start(next: KioskStart) {
    setError(null)
    const bind = (session: string) => bindMode(session, next.service_mode, next.mode_fields as Record<string, unknown>)
    try {
      try {
        await bind(context.session)
      } catch (err) {
        if (!renew || statusOf(err) !== 403) throw err
        await renew(bind)
      }
      onStart?.(next)
      setStarted(true)
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not start the order')
    }
  }

  return (
    <>
      <KioskFlow
        api={memberApi}
        modes={modes}
        onStart={start}
        idleTimeoutMs={context.idle_timeout_seconds ? context.idle_timeout_seconds * 1000 : undefined}
      />
      {error && (
        <p role="alert" className="fixed inset-x-0 bottom-4 text-center text-destructive">
          {error}
        </p>
      )}
    </>
  )
}

export default KioskGate
