import { useCallback, useEffect, useState } from 'react';
import { call } from '@ury/core';
import ModeBadge from './ModeBadge';
import ChangeServiceModeDialog, { ALLOWED_TARGETS } from './ChangeServiceModeDialog';
import CollectOrderDialog from './CollectOrderDialog';
import AttachMemberDialog from './AttachMemberDialog';

/** Service-mode fields of one POS Invoice (set by the self-ordering registry). */
export interface OrderServiceInfo {
  custom_service_mode?: string | null;
  custom_ury_order_number?: string | null;
  custom_mode_fields?: string | Record<string, unknown> | null;
  restaurant_table?: string | null;
}

const COLLECT_MODES = ['COUNTER', 'PICKUP'];
const DONE_STATES = ['collected', 'no_show'];

export async function fetchOrderServiceInfo(invoice: string): Promise<OrderServiceInfo> {
  const res = (await call.get('frappe.client.get_value', {
    doctype: 'POS Invoice',
    filters: invoice,
    fieldname: JSON.stringify(['custom_service_mode', 'custom_ury_order_number', 'custom_mode_fields', 'restaurant_table']),
  })) as { message?: OrderServiceInfo };
  return res?.message || {};
}

function modeFields(raw: OrderServiceInfo['custom_mode_fields']): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

interface OrderServiceActionsProps {
  invoice: string;
  editable: boolean;
  load?: typeof fetchOrderServiceInfo;
  onChanged?: () => void;
}

/** Mode badge plus the staff actions on an open order: Change mode (SM11), Collect (SM06), Attach member (W02). */
const OrderServiceActions = ({ invoice, editable, load = fetchOrderServiceInfo, onChanged }: OrderServiceActionsProps) => {
  const [info, setInfo] = useState<OrderServiceInfo | null>(null);
  const [changed, setChanged] = useState(false);
  const [dialog, setDialog] = useState<'mode' | 'collect' | 'member' | null>(null);

  const refresh = useCallback(() => {
    load(invoice).then(setInfo).catch(() => setInfo(null));
  }, [invoice, load]);

  useEffect(() => {
    setChanged(false);
    setDialog(null);
    refresh();
  }, [refresh]);

  const mode = (info?.custom_service_mode || '').toUpperCase();
  if (!mode) return null;
  const fields = modeFields(info?.custom_mode_fields);
  const state = String(fields.fulfilment_state || '');
  const canChange = editable && (ALLOWED_TARGETS[mode] || []).length > 0;
  const canCollect = COLLECT_MODES.includes(mode) && Boolean(fields.collection_code) && !DONE_STATES.includes(state);
  const done = () => {
    setDialog(null);
    refresh();
    onChanged?.();
  };
  const btn = 'rounded-md bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-200';

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="order-service-actions">
      <ModeBadge mode={mode} changed={changed} />
      {state && <span className="text-xs text-gray-500" data-testid="fulfilment-state">{state.replace(/_/g, ' ')}</span>}
      {canChange && <button type="button" className={btn} onClick={() => setDialog('mode')}>Change mode</button>}
      {canCollect && <button type="button" className={btn} onClick={() => setDialog('collect')}>Collect</button>}
      {editable && <button type="button" className={btn} onClick={() => setDialog('member')}>Attach member</button>}
      <ChangeServiceModeDialog
        open={dialog === 'mode'}
        invoice={invoice}
        currentMode={mode}
        hasTable={Boolean(info?.restaurant_table)}
        onClose={() => setDialog(null)}
        onChanged={() => {
          setChanged(true);
          done();
        }}
      />
      <CollectOrderDialog
        isOpen={dialog === 'collect'}
        invoice={invoice}
        orderNumber={info?.custom_ury_order_number}
        onClose={() => setDialog(null)}
        onCollected={done}
      />
      <AttachMemberDialog open={dialog === 'member'} order={invoice} onClose={() => setDialog(null)} onAttached={done} />
    </div>
  );
};

export default OrderServiceActions;
