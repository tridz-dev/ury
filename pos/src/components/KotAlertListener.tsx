import { useCallback, useEffect, useState } from 'react';
import { subscribeKotPrintFailed } from '@ury/core';
import { useKotErrorChannels } from '../lib/realtime';
import { showToast } from '@ury/ui';
import { t } from '../i18n';
import { usePOSStore } from '../store/pos-store';
import { useTillAlerts } from '../store/till-alerts';
import { getProductionUnitsForBranch } from '../lib/production-api';

/**
 * KotAlertListener: A headless component that subscribes to all KOT error channels
 * for the current branch and displays toast notifications when errors occur.
 *
 * On mount, this component:
 * 1. Fetches the list of production units for the current branch
 * 2. Subscribes to the kot_error_<branch>_<production> channel for each production unit
 * 3. Warns, in a toast and the header bell, of a ticket the kitchen got late or not at all
 *
 * Multiple production units are supported: a single POS terminal can serve multiple
 * production stations, so all channels are monitored simultaneously.
 */
const KotAlertListener: React.FC = () => {
  const { posProfile } = usePOSStore();
  const branch = posProfile?.branch || '';

  const [productionUnits, setProductionUnits] = useState<string[]>([]);

  // Fetch production units on mount and when branch changes
  useEffect(() => {
    if (!branch) {
      setProductionUnits([]);
      return;
    }

    let isMounted = true;

    const loadProductionUnits = async () => {
      try {
        const units = await getProductionUnitsForBranch();
        if (isMounted) {
          setProductionUnits(units);
          if (units.length === 0) {
            console.warn(
              'KotAlertListener: no production units found for branch. ' +
              'KOT error monitoring will not be active.'
            );
          }
        }
      } catch (error) {
        console.error('KotAlertListener: failed to load production units:', error);
        if (isMounted) {
          setProductionUnits([]);
        }
      }
    };

    loadProductionUnits();

    return () => {
      isMounted = false;
    };
  }, [branch]);

  // Memoize error handler to avoid unnecessary re-subscriptions
  const tillName = posProfile?.name;
  const handleKotError = useCallback((payload: Record<string, unknown>) => {
    // The channel is the branch's; a ticket of another till's bill is that till's to chase.
    if (payload?.pos_profile && tillName && payload.pos_profile !== tillName) return;

    const { invoice, production, kot, failed, restaurant_table: table, print_job_id: printJob } = payload ?? {};
    let message = (payload?.message as string) || (payload?.error as string);
    if (!message && invoice) {
      const target = table ? t('alerts.table', { table: String(table) }) : t('alerts.bill', { invoice: String(invoice) });
      message = t(failed ? 'alerts.ticket_failed' : 'alerts.ticket_late', { target, production: String(production) });
    }
    message ||= t('alerts.ticket_unknown');

    // One warning for each ticket: a user listed twice in a branch is sent it twice.
    const key = printJob
      ? `print:${printJob}`
      : failed
        ? `failed:${invoice}:${production}`
        : kot && !payload?.message
          ? `late:${kot}`
          : undefined;
    if (useTillAlerts.getState().add(message, key)) showToast.error(message);
  }, [tillName]);

  // Subscribe to all production unit channels
  useKotErrorChannels(branch, productionUnits, handleKotError);

  // Ticket print failures arrive per user, not per production unit
  useEffect(() => subscribeKotPrintFailed(handleKotError), [handleKotError]);

  // This component has no visible UI
  return null;
};

export default KotAlertListener;
