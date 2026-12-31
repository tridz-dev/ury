import { Archive, Armchair, CircleCheck, History, Undo2, Wallet, type LucideIcon } from 'lucide-react';
import { cn, NavPanel, NavPanelItem } from '@ury/ui';
import { getOrderStatusTypes, OrderStatusType } from '../data/order-types';
import { usePOSStore } from '../store/pos-store';
import { t } from '../i18n';

interface OrderStatusSidebarProps {
  disabled?: boolean;
  selectedStatus: OrderStatusType;
  setSelectedStatus: (status: OrderStatusType) => void;
}

const statusKey = (status: string) => status.toLowerCase().replace(/ /g, '_');

const ICONS: Record<OrderStatusType, LucideIcon> = {
  Draft: Wallet,
  Unbilled: Armchair,
  'Recently Paid': History,
  Paid: CircleCheck,
  Consolidated: Archive,
  Return: Undo2,
};

/** The order tabs: a panel from 1024, a row below that. No counts: only the list in view is loaded. */
const OrderStatusSidebar = ({ disabled, selectedStatus, setSelectedStatus }: OrderStatusSidebarProps) => {
  const { posProfile } = usePOSStore();

  // Get the appropriate status types based on POS profile settings
  const statusTypes = getOrderStatusTypes(posProfile?.view_all_status, posProfile?.paid_limit);

  return (
    <nav
      aria-label={t('orders.status_title')}
      className={cn(
        'flex shrink-0 flex-col bg-muted px-2 pt-2 lg:w-48 lg:py-2 lg:pe-0 xl:w-56',
        disabled && 'opacity-50 pointer-events-none',
      )}
    >
      <NavPanel title={t('orders.status_title')} className="lg:flex-1" titleClassName="hidden lg:block">
        <div className="flex gap-1 overflow-x-auto p-1 lg:flex-col lg:overflow-y-auto lg:pt-0">
          {statusTypes.map((status) => {
            const selected = selectedStatus === status.value;
            const Icon = ICONS[status.value as OrderStatusType];
            return (
              <NavPanelItem
                key={status.value}
                icon={<Icon aria-hidden />}
                // The "newest" list is the newest `paid_limit` bills of the one "Paid, shift not closed" pages through.
                label={t(`orders.tabs.${statusKey(status.value)}`, { count: posProfile?.paid_limit ?? 0 })}
                active={selected}
                aria-pressed={undefined}
                aria-current={selected ? 'true' : undefined}
                onClick={() => setSelectedStatus(status.value as OrderStatusType)}
                disabled={disabled}
                className="w-auto shrink-0 whitespace-nowrap lg:w-full lg:whitespace-normal"
              />
            );
          })}
        </div>
      </NavPanel>
    </nav>
  );
};

export default OrderStatusSidebar;
