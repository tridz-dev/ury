import { memo, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { Button, cn, surfaceClass } from '@ury/ui';
import { useTillAlerts } from '../store/till-alerts';
import { getActiveLanguage, t } from '../i18n';

/** The warnings of this sitting. No bell while there is none; its place is kept, so nothing moves when one comes. */
function TillAlerts() {
  const alerts = useTillAlerts((s) => s.alerts);
  const clear = useTillAlerts((s) => s.clear);
  const unread = useTillAlerts((s) => s.unread);
  const markRead = useTillAlerts((s) => s.markRead);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const bell = useRef<HTMLButtonElement>(null);

  // One that arrives while the list is open has been seen.
  useEffect(() => {
    if (open && unread) markRead();
  }, [open, unread, markRead]);

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, []);

  return (
    <div
      ref={box}
      tabIndex={-1}
      className="relative h-11 w-11 flex-shrink-0 focus:outline-none"
      onKeyDown={(e) => {
        if (!open || e.key !== 'Escape') return;
        setOpen(false);
        bell.current?.focus();
      }}
      // The list covers part of the screen, so it closes as soon as the cashier goes elsewhere.
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      {alerts.length > 0 && (
        <>
          <Button
            ref={bell}
            variant="ghost"
            size="icon"
            className="relative text-muted-foreground hover:text-foreground"
            aria-label={unread ? t('alerts.title_count', { count: unread }) : t('alerts.title')}
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              markRead();
            }}
          >
            <Bell className="h-5 w-5" />
            {unread > 0 && (
              <span
                aria-hidden
                className="absolute end-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1 text-xs font-semibold tabular-nums text-card ring-2 ring-card"
              >
                {unread}
              </span>
            )}
          </Button>
          {open && (
            <div role="dialog" aria-label={t('alerts.title')} className={cn(surfaceClass, 'absolute end-0 z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] shadow-lg')}>
              <div className="flex items-center justify-between border-b border-hair ps-4 pe-1">
                <h2 className="text-sm font-semibold">{t('alerts.title')}</h2>
                <Button
                  variant="ghost"
                  size="touch"
                  className="text-muted-foreground"
                  onClick={() => {
                    // The bell goes with the list: keep the keyboard where it was.
                    box.current?.focus();
                    clear();
                    setOpen(false);
                  }}
                >
                  {t('alerts.clear')}
                </Button>
              </div>
              <ul className="max-h-80 overflow-y-auto">
                {alerts.map((alert) => (
                  <li key={alert.id} className="border-b border-hair px-4 py-2.5 last:border-b-0">
                    <p className="break-words text-sm text-foreground">{alert.message}</p>
                    <p className="text-xs text-text-tertiary">
                      {alert.at.toLocaleString(getActiveLanguage(), {
                        // An older one says its day too.
                        ...(alert.at.toDateString() !== new Date().toDateString() && { month: 'short', day: 'numeric' }),
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default memo(TillAlerts);
