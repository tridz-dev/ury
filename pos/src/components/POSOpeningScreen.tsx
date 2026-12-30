import { useEffect, useMemo, useState } from 'react';
import { Store, RefreshCw, AlertTriangle, Lock } from 'lucide-react';
import { Button, Select, SelectItem, Spinner, showToast } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import { useRootStore } from '../store/root-store';
import {
  createPOSOpening,
  getPOSOpeningContext,
  parseFrappeError,
  POSOpeningContext,
  POSOpeningPayment,
} from '../lib/pos-opening-api';
import { t } from '../i18n';
import POSOpeningPaymentTable from './POSOpeningPaymentTable';

type OpeningBlockingState =
  | 'permissionDenied'
  | 'dailyClosePending'
  | 'mainCashierNotOpen'
  | 'crossCompanyOpen'
  | 'genericError';

interface POSOpeningScreenProps {
  onSuccess?: () => void;
  onError?: (state: OpeningBlockingState, message?: string) => void;
}

const BLOCKING_ERROR_NONE = 'none';

type BlockingErrorKey =
  | typeof BLOCKING_ERROR_NONE
  | 'no_profiles'
  | 'no_payment_modes'
  | 'no_permission'
  | 'daily_close_pending'
  | 'main_cashier_not_open'
  | 'main_cashier_not_configured';

const POSOpeningScreen = ({ onSuccess, onError }: POSOpeningScreenProps) => {
  const { user } = useRootStore();

  const [context, setContext] = useState<POSOpeningContext | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [balances, setBalances] = useState<POSOpeningPayment[]>([]);
  const [zeroBalanceConfirmed, setZeroBalanceConfirmed] = useState(false);

  const loadContext = async (posProfile?: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await getPOSOpeningContext(posProfile);
      setContext(data);
    } catch (err) {
      const message = parseFrappeError(err);
      setError(message || t('pos_opening.error_loading'));

      const status = (err as { httpStatus?: number })?.httpStatus;
      if (status === 403 || /permission/i.test(message || '')) {
        onError?.('permissionDenied', message || undefined);
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadContext();
  }, []);

  useEffect(() => {
    if (!context) return;

    setBalances(
      context.payment_modes.map((mode) => ({
        mode_of_payment: mode.mode_of_payment,
        opening_amount: mode.opening_amount ?? 0,
      }))
    );
    setZeroBalanceConfirmed(false);
  }, [context]);

  const handleProfileChange = async (value: string) => {
    if (value === context?.selected_profile) return;
    await loadContext(value);
  };

  const totalOpeningBalance = useMemo(
    () => balances.reduce((sum, payment) => sum + (payment.opening_amount || 0), 0),
    [balances]
  );

  const blockingError: BlockingErrorKey = useMemo(() => {
    if (!context || isLoading) return BLOCKING_ERROR_NONE;

    if (!context.permissions.create || !context.permissions.submit) {
      return 'no_permission';
    }

    if (context.allowed_profiles.length === 0) {
      return 'no_profiles';
    }

    if (context.payment_modes.length === 0) {
      return 'no_payment_modes';
    }

    if (context.daily_close_pending) {
      return 'daily_close_pending';
    }

    if (context.multi_cashier.enabled) {
      if (!context.multi_cashier.main_cashier_configured) {
        return 'main_cashier_not_configured';
      }
      if (!context.multi_cashier.main_cashier_open) {
        return 'main_cashier_not_open';
      }
    }

    return BLOCKING_ERROR_NONE;
  }, [context, isLoading]);

  const canSubmit =
    !isLoading &&
    !isSubmitting &&
    blockingError === BLOCKING_ERROR_NONE &&
    context?.selected_profile != null;

  const mapCreateError = (message: string): string => {
    const lower = message.toLowerCase();
    if (lower.includes('pos opening entry exists')) {
      return t('pos_opening.session_already_open');
    }
    if (lower.includes('cannot assign cashier') || lower.includes('already assigned')) {
      return t('pos_opening.user_already_assigned');
    }
    if (lower.includes('main cashier pos must be open')) {
      return t('pos_opening.main_cashier_not_open');
    }
    if (lower.includes('no payment modes') || lower.includes('no mode of payment')) {
      return t('pos_opening.no_payment_modes');
    }
    if (lower.includes('default account')) {
      return t('pos_opening.payment_mode_misconfigured');
    }
    return message;
  };

  const handleSubmit = async () => {
    if (!canSubmit || !context?.selected_profile) return;

    if (totalOpeningBalance <= 0 && !zeroBalanceConfirmed) {
      setZeroBalanceConfirmed(true);
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      await createPOSOpening({
        pos_profile: context.selected_profile,
        company: context.company,
        balance_details: balances,
      });

      showToast.success(t('pos_opening.session_opened_success'));
      onSuccess?.();
    } catch (err) {
      const serverMessage = parseFrappeError(err);
      const displayMessage = serverMessage ? mapCreateError(serverMessage) : t('pos_opening.error_opening');
      setError(displayMessage);

      const status = (err as { httpStatus?: number })?.httpStatus;
      if (status === 403 || /permission/i.test(serverMessage || '')) {
        onError?.('permissionDenied', serverMessage || undefined);
      } else if (/main cashier/i.test(serverMessage || '')) {
        onError?.('mainCashierNotOpen', serverMessage || undefined);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderBlockingMessage = () => {
    switch (blockingError) {
      case 'no_permission':
        return (
          <div className="flex items-start gap-3 p-4 bg-destructive/10 border border-destructive/40 rounded-lg">
            <Lock className="w-5 h-5 text-destructive mt-0.5 shrink-0" />
            <p className="text-destructive text-sm">{t('pos_opening.no_permission')}</p>
          </div>
        );
      case 'no_profiles':
        return (
          <div className="flex items-start gap-3 p-4 bg-destructive/10 border border-destructive/40 rounded-lg">
            <AlertTriangle className="w-5 h-5 text-destructive mt-0.5 shrink-0" />
            <p className="text-destructive text-sm">{t('pos_opening.no_profiles')}</p>
          </div>
        );
      case 'no_payment_modes':
        return (
          <div className="flex items-start gap-3 p-4 bg-destructive/10 border border-destructive/40 rounded-lg">
            <AlertTriangle className="w-5 h-5 text-destructive mt-0.5 shrink-0" />
            <p className="text-destructive text-sm">{t('pos_opening.no_payment_modes')}</p>
          </div>
        );
      case 'daily_close_pending':
        return (
          <div className="flex items-start gap-3 p-4 bg-warning-tint border border-warning rounded-lg">
            <AlertTriangle className="w-5 h-5 text-warning mt-0.5 shrink-0" />
            <p className="text-warning text-sm">{t('pos_opening.previous_day_not_closed')}</p>
          </div>
        );
      case 'main_cashier_not_configured':
        return (
          <div className="flex items-start gap-3 p-4 bg-warning-tint border border-warning rounded-lg">
            <AlertTriangle className="w-5 h-5 text-warning mt-0.5 shrink-0" />
            <p className="text-warning text-sm">{t('pos_opening.main_cashier_not_configured')}</p>
          </div>
        );
      case 'main_cashier_not_open':
        return (
          <div className="flex items-start gap-3 p-4 bg-warning-tint border border-warning rounded-lg">
            <AlertTriangle className="w-5 h-5 text-warning mt-0.5 shrink-0" />
            <p className="text-warning text-sm">{t('pos_opening.main_cashier_not_open')}</p>
          </div>
        );
      default:
        return null;
    }
  };

  if (isLoading && !context) {
    return (
      <div className="fixed inset-0 bg-card flex items-center justify-center z-50">
        <Spinner message={t('pos_opening.loading')} />
      </div>
    );
  }

  const showProfileSelect = (context?.allowed_profiles.length ?? 0) > 1;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="flex max-h-full w-full max-w-2xl flex-col rounded-xl bg-card shadow-xl">
        {/* Header */}
        <div className="px-8 pt-8 pb-6 border-b border-border">
          <div className="flex items-center gap-3 mb-3">
            <div className="p-2 bg-primary-tint rounded-lg">
              <Store className="w-6 h-6 text-primary" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-foreground">
                {t('pos_opening.title')}
              </h1>
              <p className="text-sm text-muted-foreground">
                {t('pos_opening.subtitle')}
              </p>
            </div>
          </div>
        </div>

        <div className="min-h-0 space-y-6 overflow-y-auto px-8 py-6">
          {/* Who is opening which register */}
          <section className="space-y-3">
            <p className="text-base text-foreground">
              {[
                context?.user_full_name || user?.full_name || user?.name,
                !showProfileSelect && context?.selected_profile,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>

            {showProfileSelect ? (
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-foreground">
                  {t('pos_opening.pos_profile')}
                </label>
                <Select
                  value={context?.selected_profile || ''}
                  onValueChange={handleProfileChange}
                  disabled={isLoading || isSubmitting}
                  placeholder={t('pos_opening.select_profile')}
                >
                  {context?.allowed_profiles.map((profile) => (
                    <SelectItem key={profile.name} value={profile.name}>
                      {profile.label || profile.name}
                    </SelectItem>
                  ))}
                </Select>
              </div>
            ) : null}
          </section>

          {/* Opening Balance */}
          {context && context.payment_modes.length > 0 && (
            <section className="space-y-4">
              <h2 className="text-lg font-semibold text-foreground">
                {t('pos_opening.opening_balance')}
              </h2>

              <POSOpeningPaymentTable
                payments={balances}
                onChange={(next) => {
                  setBalances(next);
                  setZeroBalanceConfirmed(false);
                }}
                disabled={isSubmitting || blockingError !== BLOCKING_ERROR_NONE}
              />
            </section>
          )}
        </div>

        {/* Actions */}
        <div className="space-y-3 rounded-b-xl border-t border-border bg-card px-4 py-3">
          {/* Why the button is off, or what went wrong, sits directly above it. */}
          {error && (
            <div className="p-4 bg-destructive/10 border border-destructive/40 rounded-lg">
              <p className="text-destructive text-sm">{error}</p>
            </div>
          )}

          {zeroBalanceConfirmed && totalOpeningBalance <= 0 && (
            <div className="flex items-start gap-3 p-4 bg-warning-tint border border-warning rounded-lg">
              <AlertTriangle className="w-5 h-5 text-warning mt-0.5 shrink-0" />
              <p className="text-warning text-sm">{t('pos_opening.zero_balance_warning', { amount: formatCurrency(0) })}</p>
            </div>
          )}

          {renderBlockingMessage()}
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              onClick={() => {
                const isUryManager = Boolean(user?.roles?.includes('URY Manager'));
                if (isUryManager) {
                  window.location.href = '/ury/dashboard';
                } else {
                  window.location.href = '/pos/dashboard';
                }
              }}
              variant="outline"
              size="lg"
              className="w-full sm:w-auto"
            >
              {t('pos_opening.back_to_dashboard')}
            </Button>

            {(error || !context || blockingError !== BLOCKING_ERROR_NONE) && (
              <Button
                onClick={() => loadContext(context?.selected_profile || undefined)}
                disabled={isLoading || isSubmitting}
                variant="outline"
                size="lg"
                className="w-full sm:w-auto"
              >
                <RefreshCw className="w-4 h-4 me-2" />
                {t('pos_opening.retry')}
              </Button>
            )}

            <Button
              onClick={handleSubmit}
              disabled={!canSubmit}
              size="xl"
              className="w-full sm:w-auto"
            >
              {isSubmitting ? (
                <span className="flex items-center justify-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  {t('pos_opening.opening')}
                </span>
              ) : zeroBalanceConfirmed && totalOpeningBalance <= 0 ? (
                t('pos_opening.confirm_zero_balance')
              ) : (
                t('pos_opening.open_session')
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default POSOpeningScreen;
