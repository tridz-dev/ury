import { useCallback, useEffect, useState } from 'react';
import { Button, Card, CardContent, Spinner } from '@ury/ui';
import { usePOSStore } from '../store/pos-store';
import { useRootStore } from '../store/root-store';
import { getOpenPosOpeningEntries, type OpenPosOpeningEntry } from '../lib/pos-closing-api';
import { canCloseOthersShifts } from '../lib/shift-access';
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

  const formatDate = (dateString: string) => {
    try {
      const date = new Date(dateString);
      return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return dateString;
    }
  };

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
    <div className="h-full overflow-y-auto p-page-x bg-muted">
      <div className="max-w-6xl mx-auto">
        <h1 className="text-2xl font-semibold text-foreground mb-6">{t('open_entries.title')}</h1>

        <Card className="bg-card border border-border">
          <CardContent className="p-6">
            {error ? (
              <ErrorState title={error} onRetry={() => void fetchEntries()} />
            ) : loading ? (
              <div className="flex items-center justify-center py-8">
                <Spinner size="lg" />
              </div>
            ) : entries.length === 0 ? (
              <div className="text-center py-8">
                <p className="text-muted-foreground text-sm">{t('open_entries.no_sessions')}</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="text-start px-4 py-3 font-semibold text-foreground text-sm">{t('open_entries.col_user')}</th>
                      <th className="text-start px-4 py-3 font-semibold text-foreground text-sm">{t('open_entries.col_period_start')}</th>
                      <th className="text-start px-4 py-3 font-semibold text-foreground text-sm">{t('open_entries.col_pos_profile')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr key={entry.name} className="border-b border-border hover:bg-muted transition-colors">
                        <td className="px-4 py-3 text-foreground text-sm">{entry.user}</td>
                        <td className="px-4 py-3 text-muted-foreground text-sm">{formatDate(entry.period_start_date)}</td>
                        <td className="px-4 py-3 text-muted-foreground text-sm">{entry.pos_profile}</td>
                        <td className="px-4 py-2 text-end">{closeButton(entry)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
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
