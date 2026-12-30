import { ReactNode } from 'react';
import {
  RefreshCw,
  AlertTriangle,
  ShieldAlert,
  CalendarX,
  UserX,
  MapPin,
  Monitor,
  ArrowRight,
  Lock,
} from 'lucide-react';
import { Button } from '@ury/ui';
import { withReturnContext } from '@ury/core';
import { t } from '../i18n';
import type { OpeningBlockingState } from './POSOpeningProvider';
import type { POSOpeningEntryRef } from '../lib/pos-opening-api';

interface POSOpeningDialogProps {
  state: OpeningBlockingState;
  message?: string;
  existingEntry?: POSOpeningEntryRef | null;
  canAccessDesk: boolean;
  onRetry: () => void;
  onContinue: () => void;
  /**
   * Only meaningful for state='dailyClosePending'. When provided, this
   * cashier has POS Closing Entry submit permission on the pending session
   * (checked server-side, not assumed here) and can close it themselves
   * instead of just being told to contact a manager.
   */
  onCloseNow?: () => void;
}

interface StateConfig {
  icon: ReactNode;
  iconBg: string;
  iconColor: string;
  title: string;
  description: string;
  primaryAction?: {
    label: string;
    icon: ReactNode;
    onClick: () => void;
  };
}

const POSOpeningDialog = ({
  state,
  message,
  existingEntry,
  canAccessDesk,
  onRetry,
  onContinue,
  onCloseNow,
}: POSOpeningDialogProps) => {
  const handleSwitchToDesk = () => {
    // Opens in a new tab, so the POS tab itself is still there to come back
    // to -- but the desk tab still gets a "Back to POS" chip via the return
    // context, since users routinely lose track of which tab is which.
    window.open(`${window.location.origin}${withReturnContext('/desk/ury')}`, '_blank');
  };

  const stateConfig: Record<OpeningBlockingState, StateConfig> = {
    permissionDenied: {
      icon: <ShieldAlert className="h-8 w-8 text-destructive" />,
      iconBg: 'bg-destructive/10',
      iconColor: 'text-destructive',
      title: t('errors.posOpening.permission_denied'),
      description: t('pos.opening.contact_manager'),
    },
    dailyClosePending: {
      icon: <CalendarX className="h-8 w-8 text-warning" />,
      iconBg: 'bg-warning-tint',
      iconColor: 'text-warning',
      title: t('errors.posOpening.daily_close_pending'),
      description: onCloseNow
        ? t('pos.opening.daily_close_pending_actionable')
        : t('pos.opening.contact_manager'),
      primaryAction: onCloseNow
        ? {
            label: t('pos.opening.close_now'),
            icon: <Lock className="w-5 h-5 me-2" />,
            onClick: onCloseNow,
          }
        : undefined,
    },
    mainCashierNotOpen: {
      icon: <UserX className="h-8 w-8 text-warning" />,
      iconBg: 'bg-warning-tint',
      iconColor: 'text-warning',
      title: t('errors.posOpening.main_cashier_not_open'),
      description: message || t('pos.opening.contact_manager'),
      primaryAction: {
        label: t('pos.opening.retry'),
        icon: <RefreshCw className="w-5 h-5 me-2" />,
        onClick: onRetry,
      },
    },
    crossCompanyOpen: {
      icon: <MapPin className="h-8 w-8 text-primary" />,
      iconBg: 'bg-primary-tint',
      iconColor: 'text-primary',
      title: t('pos.opening.session_elsewhere_title'),
      description: t('pos.opening.session_elsewhere_message', {
        location: existingEntry
          ? `${existingEntry.company} / ${existingEntry.branch || existingEntry.pos_profile}`
          : '',
      }),
      primaryAction: {
        label: t('pos.opening.continue_to_pos'),
        icon: <ArrowRight className="w-5 h-5 me-2" />,
        onClick: onContinue,
      },
    },
    genericError: {
      icon: <AlertTriangle className="h-8 w-8 text-destructive" />,
      iconBg: 'bg-destructive/10',
      iconColor: 'text-destructive',
      title: t('errors.posOpening.generic', {
        message: message || t('errors.posOpening.load_failed'),
      }),
      description: t('pos.opening.contact_manager'),
      primaryAction: {
        label: t('pos.opening.retry'),
        icon: <RefreshCw className="w-5 h-5 me-2" />,
        onClick: onRetry,
      },
    },
  };

  const config = stateConfig[state];

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-card rounded-lg p-8 max-w-md w-full mx-4 shadow-xl">
        <div className="text-center">
          <div
            className={`mx-auto flex items-center justify-center h-16 w-16 rounded-full mb-6 ${config.iconBg}`}
          >
            {config.icon}
          </div>

          <h2 className="text-2xl font-bold text-foreground mb-4">{config.title}</h2>

          <p className="text-muted-foreground mb-8 text-lg">{config.description}</p>

          <div className="space-y-3">
            {config.primaryAction && (
              <Button onClick={config.primaryAction.onClick} size="lg" className="w-full">
                {config.primaryAction.icon}
                {config.primaryAction.label}
              </Button>
            )}

            {canAccessDesk && (
              <Button
                onClick={handleSwitchToDesk}
                variant="outline"
                size="lg"
                className="w-full"
              >
                <Monitor className="w-5 h-5 me-2" />
                {t('pos.switch_to_desk')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default POSOpeningDialog;
