import { cn } from '@ury/ui';
import { Button } from '@ury/ui';
import { getOrderStatusTypes, OrderStatusType } from '../data/order-types';
import { usePOSStore } from '../store/pos-store';
import { t } from '../i18n';

interface OrderStatusSidebarProps {
  disabled?: boolean;
  selectedStatus: OrderStatusType;
  setSelectedStatus: (status: OrderStatusType) => void;
}

const statusKey = (status: string) => status.toLowerCase().replace(/ /g, '_');

/** The order tabs: a column with a help line each from 1024, a row of chips below that. */
const OrderStatusSidebar = ({ disabled, selectedStatus, setSelectedStatus }: OrderStatusSidebarProps) => {
  const { posProfile } = usePOSStore();

  // Get the appropriate status types based on POS profile settings
  const statusTypes = getOrderStatusTypes(posProfile?.view_all_status, posProfile?.paid_limit);
  // "Recently paid" is the newest `paid_limit` bills of the same list "Paid" pages through.
  const help = (status: string) => t(`orders.tab_help.${statusKey(status)}`, { count: posProfile?.paid_limit ?? 0 });

  return (
    <div
      className={cn(
        'shrink-0 bg-card border-b border-border lg:w-52 xl:w-64 lg:border-b-0 lg:border-e lg:overflow-y-auto',
        disabled && 'opacity-50 pointer-events-none',
      )}
    >
      <nav className="p-2 lg:p-3">
        <h2 className="hidden lg:block text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2 px-3">
          {t('orders.status_title')}
        </h2>
        <div className="flex gap-1 overflow-x-auto lg:flex-col">
          {statusTypes.map((status) => {
            const selected = selectedStatus === status.value;
            return (
              <Button
                key={status.value}
                onClick={() => setSelectedStatus(status.value as OrderStatusType)}
                variant="ghost"
                aria-current={selected ? 'true' : undefined}
                className={cn(
                  'h-auto min-h-11 shrink-0 flex-col items-start justify-center gap-1 whitespace-nowrap px-3 py-2 text-start lg:w-full lg:whitespace-normal',
                  selected ? 'bg-accent font-semibold text-foreground' : 'text-muted-foreground',
                )}
                disabled={disabled}
              >
                <span className="text-sm leading-tight">{t(`orders.tabs.${statusKey(status.value)}`)}</span>
                <span className="hidden text-xs font-normal leading-snug text-muted-foreground lg:block">
                  {help(status.value)}
                </span>
              </Button>
            );
          })}
        </div>
        <p className="px-3 pt-1 text-xs text-muted-foreground lg:hidden">
          {help(selectedStatus)}
        </p>
      </nav>
    </div>
  );
};

export default OrderStatusSidebar;
