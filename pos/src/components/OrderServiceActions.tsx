import { useCallback, useEffect, useState } from 'react';
import { call } from '@ury/core';
import { Button } from '@ury/ui';
import ModeBadge from './ModeBadge';
import ChangeServiceModeDialog, { ALLOWED_TARGETS } from './ChangeServiceModeDialog';
import CollectOrderDialog from './CollectOrderDialog';
import AttachMemberDialog from './AttachMemberDialog';
import ReleaseHeldOrderDialog from './ReleaseHeldOrderDialog';
import { memberIdentifyMethod } from '../lib/member-lookup';
import { t } from '../i18n';

/** Service-mode fields of one POS Invoice (set by the self-ordering registry). */
export interface OrderServiceInfo {
  custom_service_mode?: string | null;
  custom_ury_order_number?: string | null;
  custom_mode_fields?: string | Record<string, unknown> | null;
  restaurant_table?: string | null;
  custom_ordering_session?: string | null;
  /** The kitchen has not got this order yet: its tickets wait for payment. */
  awaiting_payment?: boolean;
  /** Set for a counter or pickup order without a collection code, once the kitchen is done and the profile asks for no code. */
  collect_without_code?: { to_pay: number };
}

const COLLECT_MODES = ['COUNTER', 'PICKUP'];
const DONE_STATES = ['collected', 'no_show'];

export async function fetchOrderServiceInfo(invoice: string): Promise<OrderServiceInfo> {
  const res = (await call.get('frappe.client.get_value', {
    doctype: 'POS Invoice',
    filters: invoice,
    fieldname: JSON.stringify(['custom_service_mode', 'custom_ury_order_number', 'custom_mode_fields', 'restaurant_table', 'custom_ordering_session']),
  })) as { message?: OrderServiceInfo };
  const info = res?.message || {};
  const [awaiting, withoutCode] = await Promise.all([
    // Only orders from a guest ordering session are ever held.
    info.custom_ordering_session ? isAwaitingPayment(invoice) : undefined,
    isWaitingToCollect(info) && !modeFields(info.custom_mode_fields).collection_code ? readyWithoutCode(invoice) : undefined,
  ]);
  return { ...info, awaiting_payment: awaiting, collect_without_code: withoutCode };
}

/** A counter or pickup order that nobody has handed over yet. The kitchen may still be busy with it. */
function isWaitingToCollect(info: OrderServiceInfo): boolean {
  return (
    COLLECT_MODES.includes((info.custom_service_mode || '').toUpperCase()) &&
    !DONE_STATES.includes(String(modeFields(info.custom_mode_fields).fulfilment_state || ''))
  );
}

async function readyWithoutCode(invoice: string): Promise<OrderServiceInfo['collect_without_code']> {
  try {
    const res = (await call.get('ury.ury.api.collect_order.collect_without_code', { invoice })) as {
      message?: { ready: boolean; to_pay: number };
    };
    return res?.message?.ready ? { to_pay: Number(res.message.to_pay) || 0 } : undefined;
  } catch {
    return undefined;
  }
}

async function isAwaitingPayment(invoice: string): Promise<boolean> {
  try {
    const res = (await call.get('frappe.client.get_list', {
      doctype: 'URY KOT',
      filters: JSON.stringify({ invoice, docstatus: 1, order_status: 'Awaiting Payment' }),
      fields: JSON.stringify(['name']),
      limit_page_length: 1,
    })) as { message?: unknown[] };
    return Boolean(res?.message?.length);
  } catch {
    return false;
  }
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
  /** Opens the payment of this order. Left out when the user may not take payments. */
  onPay?: () => void;
}

/** Mode badge plus the staff actions on an open order: Change mode (SM11), Collect (SM06), Send to kitchen (held for payment), Attach member (W02, only with a member lookup app). */
const OrderServiceActions = ({ invoice, editable, load = fetchOrderServiceInfo, onChanged, onPay }: OrderServiceActionsProps) => {
  const [info, setInfo] = useState<OrderServiceInfo | null>(null);
  const [changed, setChanged] = useState(false);
  const [dialog, setDialog] = useState<'mode' | 'collect' | 'release' | 'member' | null>(null);

  const refresh = useCallback(() => {
    load(invoice).then(setInfo).catch(() => setInfo(null));
  }, [invoice, load]);

  useEffect(() => {
    setChanged(false);
    setDialog(null);
    refresh();
  }, [refresh]);

  const mode = (info?.custom_service_mode || '').toUpperCase();
  const canRelease = editable && Boolean(info?.awaiting_payment);
  if (!mode && !canRelease) return null;
  const fields = modeFields(info?.custom_mode_fields);
  const state = String(fields.fulfilment_state || '');
  const canChange = editable && (ALLOWED_TARGETS[mode] || []).length > 0;
  const canCollect = isWaitingToCollect(info ?? {}) && Boolean(fields.collection_code || info?.collect_without_code);
  const canAttach = editable && Boolean(mode) && Boolean(memberIdentifyMethod());
  const done = () => {
    setDialog(null);
    refresh();
    onChanged?.();
  };

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="order-service-actions">
      {mode && <ModeBadge mode={mode} changed={changed} />}
      {state && <span className="text-13 text-muted-foreground" data-testid="fulfilment-state">{state === 'collected' ? t('collect_order.action') : state.replace(/_/g, ' ')}</span>}
      {canChange && <Button variant="outline" size="touch" onClick={() => setDialog('mode')}>{t('orders.change_mode')}</Button>}
      {canCollect && <Button variant="outline" size="touch" onClick={() => setDialog('collect')}>{t('orders.collect')}</Button>}
      {canRelease && <Button variant="outline" size="touch" onClick={() => setDialog('release')}>{t('release_held.action')}</Button>}
      {canAttach && <Button variant="outline" size="touch" onClick={() => setDialog('member')}>{t('orders.attach_member')}</Button>}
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
        needsCode={Boolean(fields.collection_code)}
        toPay={info?.collect_without_code?.to_pay}
        onPay={onPay}
        onClose={() => setDialog(null)}
        onCollected={done}
      />
      <ReleaseHeldOrderDialog
        open={dialog === 'release'}
        invoice={invoice}
        orderNumber={info?.custom_ury_order_number}
        onClose={() => setDialog(null)}
        onReleased={done}
      />
      <AttachMemberDialog open={dialog === 'member'} order={invoice} onClose={() => setDialog(null)} onAttached={done} />
    </div>
  );
};

export default OrderServiceActions;
