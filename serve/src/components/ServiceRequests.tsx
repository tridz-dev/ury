import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { Bell } from 'lucide-react'
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle } from '@ury/ui'
import {
  acknowledgeServiceRequest,
  listOpenServiceRequests,
  resolveServiceRequest,
  type ServiceRequest,
} from '../lib/service-request-api'
import { t } from '../i18n'
import { Notice } from './Notice'

// There is no realtime channel for these requests yet, so the list is read again and again.
const POLL_INTERVAL_MS = 15000

interface ServiceRequestsValue {
  requests: ServiceRequest[]
  stale: boolean
  load: () => Promise<void>
}

const ServiceRequestsContext = createContext<ServiceRequestsValue | null>(null)

/** Reads the guests' open requests for the whole app; each page shows them in its header. */
export function ServiceRequestsProvider({ branch, children }: { branch: string | null; children: ReactNode }) {
  const [requests, setRequests] = useState<ServiceRequest[]>([])
  const [stale, setStale] = useState(false)

  const load = useCallback(async () => {
    if (!branch) return
    try {
      setRequests(await listOpenServiceRequests(branch))
      setStale(false)
    } catch (error) {
      console.error('Could not read the service requests', error)
      setStale(true)
    }
  }, [branch])

  useEffect(() => {
    void load()
    const interval = window.setInterval(load, POLL_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [load])

  return <ServiceRequestsContext.Provider value={{ requests, stale, load }}>{children}</ServiceRequestsContext.Provider>
}

function age(requestedAt: string): string {
  const minutes = Math.round((Date.now() - new Date(requestedAt.replace(' ', 'T')).getTime()) / 60000)
  return minutes < 1 ? t('serve.just_now') : t('serve.minutes_ago', { n: minutes })
}

/** The bell in a page header, with the number of open requests, and the list behind it. */
export function ServiceRequestsButton() {
  const context = useContext(ServiceRequestsContext)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  if (!context) return null
  const { requests, stale, load } = context

  const act = async (name: string, action: (name: string) => Promise<unknown>) => {
    setBusy(name)
    setFailed(false)
    try {
      await action(name)
      await load()
    } catch (error) {
      console.error('Could not save the service request', error)
      setFailed(true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={requests.length ? t('serve.requests_n', { n: requests.length }) : t('serve.requests')}
        onClick={() => setOpen(true)}
      >
        <span className="relative inline-flex">
          <Bell className="h-5 w-5" aria-hidden />
          {requests.length > 0 && (
            <span
              className="absolute -end-2.5 -top-2.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-13 font-semibold text-destructive-foreground"
              aria-hidden
            >
              {requests.length}
            </span>
          )}
        </span>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          variant="large"
          className="flex max-h-dialog-max-h flex-col gap-0 p-0"
          onClose={() => setOpen(false)}
          aria-describedby={undefined}
        >
          <DialogHeader className="border-b border-border px-4 py-3">
            <DialogTitle>{t('serve.requests')}</DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto">
            {failed ? (
              <Notice className="m-4 w-auto">{t('serve.request_failed')}</Notice>
            ) : (
              stale && (
                <Notice
                  tone="warning"
                  className="m-4 w-auto"
                  action={{ label: t('common.retry'), onClick: () => void load() }}
                >
                  {t('serve.requests_failed')}
                </Notice>
              )
            )}
            {requests.length === 0 && !stale && (
              <p className="px-4 py-12 text-center text-base text-muted-foreground">{t('serve.no_requests')}</p>
            )}
            <ul className="divide-y divide-border">
              {requests.map((request) => (
                <li key={request.name} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="break-words text-base font-medium text-foreground">
                      {t('serve.table', { table: request.table })} ·{' '}
                      {request.request_type === 'Bill' ? t('serve.request_bill') : t('serve.request_assistance')}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {[age(request.requested_at), request.status === 'Acknowledged' && t('serve.request_seen')]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {request.status === 'Open' && (
                      <Button
                        variant="ghost"
                        size="touch"
                        disabled={busy === request.name}
                        onClick={() => void act(request.name, acknowledgeServiceRequest)}
                      >
                        {t('serve.mark_seen')}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="touch"
                      disabled={busy === request.name}
                      onClick={() => void act(request.name, resolveServiceRequest)}
                    >
                      {t('serve.mark_done')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
