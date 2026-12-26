import { useEffect, useState } from 'react'
import { ModeSelector as RegistrySelector } from '../../modes/ModeSelector'
import type { ModesResponse, PublicEntry } from '../../modes/types'
import type { PortalMode } from '../../lib/entry'
import { getServiceModes, portalModeFor } from '../../lib/serviceModes'
import LegacyModeSelector from './ModeSelector'

interface RegistryModeSelectorProps {
  branch: string | null
  /** `serviceMode` is the registry code chosen (null on the legacy fallback). */
  onChoose: (mode: PortalMode, serviceMode: PublicEntry | null) => void
  load?: typeof getServiceModes
}

/**
 * Portal mode step driven by the service-mode registry (GET modes ->
 * Dining/Takeaway -> mode). Table modes need the QR proof, so they are not
 * offered here. Falls back to the fixed Pickup/Delivery chooser when the
 * registry cannot be read.
 */
function RegistryModeSelector({ branch, onChoose, load = getServiceModes }: RegistryModeSelectorProps) {
  const [modes, setModes] = useState<ModesResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    load({ branch })
      .then((res) => live && setModes(res))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [branch, load])

  if (failed) return <LegacyModeSelector branch={branch} onChoose={(mode) => onChoose(mode, null)} />
  if (!modes) {
    return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Loading…</div>
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4 py-8">
      {branch && <p className="text-center text-sm text-muted-foreground">{branch}</p>}
      <RegistrySelector
        modes={modes}
        onSelect={(entry) => {
          const portal = portalModeFor(entry)
          if (portal) onChoose(portal, entry)
        }}
      />
      <div className="rounded-lg border border-dashed p-4 text-start" data-testid="dine-in-hint">
        <span className="block text-sm text-muted-foreground">Scan the QR code on your table to order from it.</span>
      </div>
    </div>
  )
}

export default RegistryModeSelector
