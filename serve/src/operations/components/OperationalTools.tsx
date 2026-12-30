import { useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Spinner,
  cn,
  messageToPlainText,
  selectedClass,
} from '@ury/ui'
import type { PrintJobRow } from '../api/printers'
import { useNotifications } from '../hooks/useNotifications'
import { usePrinterHealth } from '../hooks/usePrinterHealth'
import type { OperationsIdentityProps } from '../types'
import { ClosingChecklist } from './OpeningChecklist'
import {
  filterPrintJobs,
  formatLastUpdated,
  formatPrintJobTime,
  formatSuccessRate,
  formatSyncTime,
  getPrintJobStatus,
  isPrinterOffline,
  isPrinterOnline,
} from '../utils/printerStatus'
import { Bell, ClipboardCheck, Printer } from 'lucide-react'
import { t } from '../../i18n'
import { ActionMenu, type ActionMenuItem } from '../../components/ActionMenu'

export interface OperationalToolsProps extends OperationsIdentityProps {
  className?: string
  /** Disable background polls (useful in tests). */
  pollingEnabled?: boolean
  /** The page's own actions, after these. */
  extraItems?: ActionMenuItem[]
}

function stripHtml(html?: string): string {
  if (!html) return ''
  return messageToPlainText(html).replace(/\s+/g, ' ').trim()
}

/**
 * The "more" menu of the Tables page: notifications (15s unread poll), printer
 * health (30s) with the print jobs dialog, and the closing checklist. Pass identity props only — no store imports.
 */
export function OperationalTools({
  user,
  posProfile,
  branch,
  className,
  pollingEnabled = true,
  extraItems = [],
}: OperationalToolsProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [printersOpen, setPrintersOpen] = useState(false)
  const [closingOpen, setClosingOpen] = useState(false)
  const [jobsOpen, setJobsOpen] = useState(false)
  const [jobFilterPrinter, setJobFilterPrinter] = useState<string | null>(null)
  const [jobFilterStatus, setJobFilterStatus] = useState<string | null>(null)

  const notifications = useNotifications({
    user,
    enabled: pollingEnabled && Boolean(user),
  })
  const printers = usePrinterHealth({
    user,
    enabled: pollingEnabled && Boolean(user),
  })

  useEffect(() => {
    if (notificationsOpen) {
      void notifications.openAndLoad()
    }
    // intentionally only when dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notificationsOpen])

  // Full listing (limit *) once per open / sync — filter client-side like RN.
  useEffect(() => {
    if (jobsOpen) {
      void printers.loadJobs({})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobsOpen])

  const printerTabs = useMemo(() => {
    const fromHealth = printers.printers.map(
      (p) => p.printer_name || p.name || ''
    )
    const fromJobs = printers.jobs.map(
      (j) => j.printer_name || j.printer || ''
    )
    return Array.from(new Set([...fromHealth, ...fromJobs].filter(Boolean)))
  }, [printers.printers, printers.jobs])

  const visibleJobs = useMemo(
    () => filterPrintJobs(printers.jobs, jobFilterPrinter, jobFilterStatus),
    [printers.jobs, jobFilterPrinter, jobFilterStatus]
  )

  const printerProblem = printers.summary.indicator === 'bad' && printers.printers.length > 0
  const items: ActionMenuItem[] = [
    {
      key: 'notifications',
      label:
        notifications.unreadCount > 0
          ? t('ops.notifications_unread', { n: notifications.unreadCount })
          : t('ops.notifications'),
      icon: Bell,
      onSelect: () => setNotificationsOpen(true),
      alert: notifications.unreadCount > 0,
    },
    {
      key: 'printers',
      label: printerProblem ? t('ops.printer_problem') : t('ops.printers'),
      icon: Printer,
      onSelect: () => setPrintersOpen(true),
      alert: printerProblem,
    },
    {
      key: 'closing',
      label: t('ops.closing_title'),
      icon: ClipboardCheck,
      onSelect: () => setClosingOpen(true),
    },
    ...extraItems,
  ]

  return (
    <div className={cn('shrink-0', className)}>
      <ActionMenu label={t('common.more')} items={items} open={menuOpen} onOpenChange={setMenuOpen} />

      {closingOpen && user && posProfile ? (
        <ClosingChecklist
          user={user}
          posProfile={posProfile}
          branch={branch}
          onClose={() => setClosingOpen(false)}
        />
      ) : null}

      <Dialog open={notificationsOpen} onOpenChange={setNotificationsOpen}>
        <DialogContent
          variant="large"
          className="flex max-h-dialog-max-h flex-col gap-0 p-0"
          onClose={() => setNotificationsOpen(false)}
          aria-describedby={undefined}
        >
          <DialogHeader className="border-b border-border px-4 py-3">
            <DialogTitle>{t('ops.notifications')}</DialogTitle>
          </DialogHeader>
          <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
            {notifications.error && (
              <Alert variant="danger">
                <p className="text-sm">{notifications.error}</p>
              </Alert>
            )}
            {notifications.loading && <Spinner message={t('ops.loading')} />}
            {!notifications.loading && notifications.rows.length === 0 && (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t('ops.no_notifications')}
              </p>
            )}
            {notifications.rows.map((row) => {
              const unread = Number(row.read) === 0
              return (
                <button
                  key={row.name}
                  type="button"
                  disabled={Boolean(notifications.markingId)}
                  className={cn(
                    'w-full rounded-lg border border-border p-3 text-start transition-colors',
                    unread ? 'bg-primary-tint' : 'bg-card',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                  )}
                  onClick={() => {
                    if (unread) void notifications.markRead(row.name)
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 break-words text-base font-medium">{row.subject || row.name}</p>
                    {unread ? (
                      <Badge variant="info" className="shrink-0">
                        {t('ops.unread')}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-1 text-13 text-muted-foreground">
                    {stripHtml(row.email_content) || '—'}
                  </p>
                  <p className="mt-1 text-13 text-muted-foreground">
                    {row.creation || ''}
                  </p>
                </button>
              )
            })}
            {!notifications.isListEnd && (
              <Button
                type="button"
                variant="outline"
                size="touch"
                className="w-full"
                disabled={notifications.loadingMore}
                onClick={() => void notifications.loadMore()}
              >
                {notifications.loadingMore ? t('ops.loading') : t('ops.load_more')}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={printersOpen} onOpenChange={setPrintersOpen}>
        <DialogContent
          variant="large"
          className="flex max-h-dialog-max-h flex-col gap-0 p-0"
          onClose={() => setPrintersOpen(false)}
          aria-describedby={undefined}
        >
          <DialogHeader className="flex flex-row items-center justify-between gap-2 border-b border-border py-3 pe-14 ps-4 text-start">
            <div>
              <DialogTitle>{t('ops.printers')}</DialogTitle>
              <p className="text-13 text-muted-foreground">
                {t('ops.synced', { time: formatSyncTime(printers.lastSyncedAt) })}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={printers.loading}
              onClick={() => void printers.refreshHealth()}
            >
              {t('ops.sync')}
            </Button>
          </DialogHeader>
          <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
            {printers.health.status === 'unavailable' && (
              <Alert variant="warning">
                <p className="font-medium">{t('ops.printers_unavailable')}</p>
              </Alert>
            )}
            {printers.health.status === 'error' && (
              <Alert variant="danger">
                <p className="text-sm">{printers.health.message}</p>
              </Alert>
            )}
            {printers.loading && printers.printers.length === 0 && (
              <Spinner message={t('ops.checking_printers')} />
            )}
            {printers.health.status === 'ok' &&
              printers.printers.length === 0 &&
              !printers.loading && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t('ops.no_printers')}
                </p>
              )}
            {printers.printers.map((printer, index) => {
              const label =
                printer.printer_name ||
                printer.device_name ||
                printer.name ||
                t('ops.printer_n', { n: index + 1 })
              const online = isPrinterOnline(printer)
              const offline = isPrinterOffline(printer)
              return (
                <button
                  key={`${label}-${printer.ip_address || printer.ip || index}`}
                  type="button"
                  className="w-full rounded-lg border border-border p-3 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    setJobFilterPrinter(label)
                    setJobFilterStatus(null)
                    setPrintersOpen(false)
                    setJobsOpen(true)
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 break-words text-base font-medium">{label}</p>
                    <Badge
                      variant={
                        online ? 'success' : offline ? 'danger' : 'secondary'
                      }
                    >
                      {online ? t('ops.online') : offline ? t('ops.offline') : t('ops.unknown')}
                    </Badge>
                  </div>
                  {printer.device_name &&
                  printer.device_name !== printer.printer_name ? (
                    <p className="mt-1 text-13 text-muted-foreground">
                      {printer.device_name}
                    </p>
                  ) : null}
                  <p className="mt-1 text-13 text-muted-foreground">
                    {t('ops.address', { ip: printer.ip_address || printer.ip || '—' })}
                  </p>
                  <p className="mt-1 text-13 text-muted-foreground">
                    {t('ops.printer_stats', { ok: printer.success ?? '—', failed: printer.failed ?? '—' })} ·{' '}
                    {formatSuccessRate(printer.success_rate)}
                  </p>
                  <p className="mt-1 text-13 text-muted-foreground">
                    {t('ops.updated', { time: formatLastUpdated(printer.last_updated) })}
                  </p>
                </button>
              )
            })}
          </div>
          <footer className="flex justify-end border-t border-border px-4 py-3">
            <Button
              type="button"
              variant="outline"
              size="touch"
              onClick={() => {
                setJobFilterPrinter(null)
                setJobFilterStatus(null)
                setPrintersOpen(false)
                setJobsOpen(true)
              }}
            >
              {t('ops.jobs')}
            </Button>
          </footer>
        </DialogContent>
      </Dialog>

      <Dialog open={jobsOpen} onOpenChange={setJobsOpen}>
        <DialogContent
          variant="xlarge"
          className="flex max-h-dialog-max-h flex-col gap-0 p-0"
          onClose={() => setJobsOpen(false)}
          aria-describedby={undefined}
        >
          <DialogHeader className="flex flex-row items-center justify-between gap-2 border-b border-border py-3 pe-14 ps-4 text-start">
            <div>
              <DialogTitle>{t('ops.jobs')}</DialogTitle>
              <p className="text-13 text-muted-foreground">
                {t('ops.synced', { time: formatSyncTime(printers.jobsSyncedAt) })} ·{' '}
                {t('ops.jobs_shown', { n: visibleJobs.length, total: printers.jobs.length })}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={printers.jobsLoading}
              onClick={() => void printers.loadJobs({})}
            >
              {t('ops.sync')}
            </Button>
          </DialogHeader>
          <div className="flex gap-2 overflow-x-auto border-b border-border px-4 py-2">
            <FilterChip
              label={t('ops.all_printers')}
              active={!jobFilterPrinter}
              onClick={() => setJobFilterPrinter(null)}
            />
            {printerTabs.map((name) => (
              <FilterChip
                key={name}
                label={name}
                active={jobFilterPrinter === name}
                onClick={() => setJobFilterPrinter(name)}
              />
            ))}
          </div>
          <div className="flex gap-2 overflow-x-auto border-b border-border px-4 py-2">
            {['ALL', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED'].map(
              (status) => (
                <FilterChip
                  key={status}
                  label={status === 'ALL' ? t('ops.all_status') : statusLabel(status)}
                  active={
                    status === 'ALL'
                      ? !jobFilterStatus
                      : jobFilterStatus === status
                  }
                  onClick={() =>
                    setJobFilterStatus(status === 'ALL' ? null : status)
                  }
                />
              )
            )}
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
            {printers.jobsError && (
              <Alert variant="danger">
                <p className="text-sm">{printers.jobsError}</p>
              </Alert>
            )}
            {printers.jobsLoading && <Spinner message={t('ops.loading')} />}
            {!printers.jobsLoading && visibleJobs.length === 0 && (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t('ops.no_jobs')}
              </p>
            )}
            {visibleJobs.map((job) => (
              <JobRow
                key={job.name}
                job={job}
                selected={printers.selectedJob?.name === job.name}
                onSelect={() =>
                  printers.setSelectedJob(
                    printers.selectedJob?.name === job.name ? null : job
                  )
                }
              />
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function statusLabel(status: string): string {
  const known = ['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED']
  return known.includes(status) ? t(`ops.status_${status.toLowerCase()}`) : status || t('ops.unknown')
}

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string
  active: boolean
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      size="touch"
      variant="tab"
      data-selected={active}
      className="shrink-0"
      aria-pressed={active}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}

function JobRow({
  job,
  selected,
  onSelect,
}: {
  job: PrintJobRow
  selected: boolean
  onSelect: () => void
}) {
  const status = getPrintJobStatus(job)
  return (
    <button
      type="button"
      className={cn(
        'w-full rounded-lg border border-border p-3 text-start',
        selected && selectedClass
      )}
      onClick={onSelect}
      aria-expanded={selected}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 break-words text-base font-medium">
          {job.job_type || job.invoice || job.reference_name || job.name}
        </p>
        <Badge
          variant={
            status === 'FAILED'
              ? 'danger'
              : status === 'COMPLETED'
                ? 'success'
                : 'secondary'
          }
        >
          {statusLabel(status)}
        </Badge>
      </div>
      <p className="mt-1 text-13 text-muted-foreground">
        {formatPrintJobTime(job)} · {job.printer_name || job.printer || '—'}
      </p>
      {selected && (
        <dl className="mt-3 grid grid-cols-2 gap-2 text-13">
          <Detail label={t('ops.job_id')} value={job.print_job_id || job.name} />
          <Detail label={t('ops.job_bill')} value={job.invoice || job.reference_name} />
          <Detail label={t('ops.job_table')} value={job.table} />
          <Detail label={t('ops.job_owner')} value={job.job_owner} />
          <Detail
            label={t('ops.job_failure')}
            value={job.failure_reason}
            className="col-span-2"
          />
        </dl>
      )}
    </button>
  )
}

function Detail({
  label,
  value,
  className,
}: {
  label: string
  value?: string
  className?: string
}) {
  return (
    <div className={className}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium text-foreground">{value || '—'}</dd>
    </div>
  )
}
