import { useCallback, useEffect, useState } from 'react';
import { Button, Spinner } from '@ury/ui';
import { usePOSStore } from '../store/pos-store';
import { useRootStore } from '../store/root-store';
import { getOpenPosOpeningEntries, type OpenPosOpeningEntry } from '../lib/pos-closing-api';
import { canCloseOthersShifts, formatShiftStart, shiftAgeMinutes } from '../lib/shift-access';
import ErrorState from '../components/common/ErrorState';
import POSClosingDialog from '../components/POSClosingDialog';
import { t } from '../i18n';

export default function OpenEntries() {
  const { posProfile, setShowVoluntaryClosing } = usePOSStore();
  const { user } = useRootStore();
  const [entries, setEntries] = useState<OpenPosOpeningEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A manager closing another cashier's shift.
  const [closingEntry, setClosingEntry] = useState<string | null>(null);

  const fetchEntries = useCallback(async () => {
    if (!posProfile?.name) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await getOpenPosOpeningEntries(posProfile.name);
      setEntries(data);
    } catch (err) {
      console.error('Error fetching open entries:', err);
      setError(t('open_entries.error_load'));
    } finally {
      setLoading(false);
    }
  }, [posProfile?.name]);

  useEffect(() => {
    void fetchEntries();
  }, [fetchEntries]);

  const openFor = (entry: OpenPosOpeningEntry) => {
    const time = formatShiftStart(entry.period_start_date);
    const minutes = shiftAgeMinutes(entry.period_start_date);
    if (minutes === null) return t('open_entries.since', { time });
    const duration =
      minutes < 60
        ? t('open_entries.minutes', { count: minutes })
        : t('open_entries.hours', { count: Math.floor(minutes / 60) });
    return t('open_entries.since_for', { time, duration });
  };

  // The reply carries user ids only; the signed-in user's name is the one we have.
  const personName = (entry: OpenPosOpeningEntry) =>
    entry.user === user?.name ? user.full_name || entry.user : entry.user;

  const closeButton = (entry: OpenPosOpeningEntry) => {
    const own = entry.user === user?.name;
    if (!own && !(user && canCloseOthersShifts(user))) return null;
    return (
      <Button
        variant="outline"
        className="h-11"
        // The own shift closes through the shift gate, which then rechecks it.
        onClick={() => (own ? setShowVoluntaryClosing(true) : setClosingEntry(entry.name))}
      >
        {t('header.close_shift')}
      </Button>
    );
  };

  return (
    <div className="h-full overflow-y-auto bg-muted p-4">
      <div className="mx-auto max-w-3xl">
        <h1 className="mb-4 text-2xl font-semibold text-foreground">{t('open_entries.title')}</h1>

        {error ? (
          <ErrorState title={error} onRetry={() => void fetchEntries()} />
        ) : loading ? (
          <div className="flex items-center justify-center py-8">
            <Spinner />
          </div>
        ) : entries.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {t('open_entries.no_sessions')}
          </p>
        ) : (
          <ul className="space-y-2">
            {entries.map((entry) => (
              <li
                key={entry.name}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card p-4"
              >
                <div className="min-w-0 flex-1">
                  <p dir="auto" className="break-words text-base font-semibold text-foreground">
                    {personName(entry)}
                  </p>
                  <p className="text-sm text-muted-foreground">{openFor(entry)}</p>
                </div>
                <p className="text-sm text-muted-foreground">{entry.pos_profile}</p>
                {closeButton(entry)}
              </li>
            ))}
          </ul>
        )}
      </div>

      {closingEntry && (
        <POSClosingDialog
          open
          openingEntryName={closingEntry}
          onOpenChange={(open) => {
            if (!open) setClosingEntry(null);
          }}
          onClosingSubmitted={fetchEntries}
        />
      )}
    </div>
  );
}
