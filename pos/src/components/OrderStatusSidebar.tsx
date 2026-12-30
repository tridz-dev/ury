import { cn, selectedClass } from '@ury/ui';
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

/** The order tabs: a column from 1024, a row of chips below that. */
const OrderStatusSidebar = ({ disabled, selectedStatus, setSelectedStatus }: OrderStatusSidebarProps) => {
  const { posProfile } = usePOSStore();

  // Get the appropriate status types based on POS profile settings
  const statusTypes = getOrderStatusTypes(posProfile?.view_all_status, posProfile?.paid_limit);

  return (
    <div
      className={cn(
        'shrink-0 bg-card border-b border-border lg:w-44 xl:w-52 lg:border-b-0 lg:border-e lg:overflow-y-auto',
        disabled && 'opacity-50 pointer-events-none',
      )}
    >
      <nav className="p-2 lg:p-3">
        <h2 className="hidden lg:block text-sm font-medium text-muted-foreground uppercase tracking-wide mb-2 px-3">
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
                  'h-auto min-h-12 shrink-0 justify-start whitespace-nowrap border px-3 py-2 text-start text-sm lg:w-full lg:whitespace-normal',
                  // The "newest" list is the newest `paid_limit` bills of the one "Paid, shift not closed" pages through.
                  selected
                    ? cn(selectedClass, 'font-semibold hover:bg-primary-tint hover:text-primary')
                    : 'border-transparent text-muted-foreground',
                )}
                disabled={disabled}
              >
                {t(`orders.tabs.${statusKey(status.value)}`, { count: posProfile?.paid_limit ?? 0 })}
              </Button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};

export default OrderStatusSidebar;
