import { Fragment, useEffect, useRef, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import { Loader2, TriangleAlert } from 'lucide-react';
import { Button, showToast } from '@ury/ui';
import { itemsNotSentToKitchen, parseFrappeError } from '@ury/core';
import { t } from '../i18n';
import { useTillAlerts } from '../store/till-alerts';
import { usePOSStore } from '../store/pos-store';
import { paymentPath, type PaymentRouteState } from '../lib/payment-route';
import { isExpired, pendingSendStep, storePendingSend, type PendingSend } from '../lib/pending-send';
import { holdRefused, holdsDishes, putBack, sendOrder, type SendResult } from '../lib/send-order';
import { useRootStore, type RootState } from '../store/root-store';

/** Outlined: this strip stands above a page that has a solid main action of its own. */
const MAIN = 'border-primary font-semibold text-primary hover:border-primary hover:bg-primary-tint hover:text-primary';

/**
 * Stays on every page while a sent order has no clear answer: what was sent, and the one way to settle it.
 * Also after a page reload, which loses the register but not the request.
 */
export default function UnconfirmedSend() {
  const pending = usePOSStore((state) => state.pendingSend);
  const user = useRootStore((state: RootState) => state.user?.name);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const captain = /^\/order(\/|$)/.test(pathname);
  const orderLoading = usePOSStore((state) => state.orderLoading);
  const selectedTable = usePOSStore((state) => state.selectedTable);
  const [busy, setBusy] = useState(false);
  const [looked, setLooked] = useState(false);
  const [now, setNow] = useState(Date.now);
  const sending = useRef(false);

  // The way to settle it changes with its age.
  useEffect(() => {
    if (!pending) {
      setLooked(false);
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [pending]);

  // A till left on overnight: the notice stays, but nothing is left behind for a later reload.
  useEffect(() => {
    if (pending && isExpired(pending, now)) storePendingSend(null);
  }, [pending, now]);

  if (!pending?.unclear) return null;
  const { request } = pending;
  const step = pendingSendStep(pending, user, Math.max(now, pending.at));

  const settle = (sent: PendingSend, result: SendResult) => {
    const store = usePOSStore.getState();
    if (result.kind === 'refused') {
      // The dishes come back as they were sent, to be changed or sent again. Not over another order, and a
      // captain has to open the table first.
      if (!holdsDishes(sent)) {
        if (captain || store.orderLoading || store.activeOrders.length > 0) {
          holdRefused(sent, result.error);
          return;
        }
        putBack(sent);
      }
      const reason = result.error ? parseFrappeError(result.error, '') : '';
      const refused = [t('unconfirmed_send.refused'), reason].filter(Boolean).join(' ');
      showToast.error(refused, { autoClose: false });
      useTillAlerts.getState().add(refused);
      if (!captain) navigate('/register');
    }
    if (result.kind !== 'saved') return;
    if (holdsDishes(sent)) store.resetOrderState();
    const notSent = itemsNotSentToKitchen(result.reply);
    const bill = (result.reply as { name?: string }).name;
    const warning = notSent.length ? t('success.not_sent_to_kitchen', { items: notSent.join(', ') }) : null;
    if (warning) useTillAlerts.getState().add(warning);
    if (sent.intent === 'pay' && bill && !captain) {
      // The payment page names the dishes no kitchen received.
      navigate(paymentPath(bill), { state: { from: '/register', notSentToKitchen: notSent } satisfies PaymentRouteState });
    } else if (warning) {
      showToast.warning(warning, { autoClose: false });
    } else {
      showToast.success(sent.request.invoice ? t('success.order_updated') : t('success.order_created'));
    }
  };

  const sendAgain = async () => {
    if (sending.current) return;
    // The clock on screen can be some seconds behind.
    if (pendingSendStep(pending, user) === 'stop') {
      setNow(Date.now());
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      settle(pending, await sendOrder(pending, true));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const openOrders = () => {
    setLooked(true);
    navigate(captain ? '/order' : '/orders');
  };

  const leave = () => {
    const store = usePOSStore.getState();
    const sent = holdsDishes(pending);
    store.setPendingSend(null);
    if (sent) store.resetOrderState();
  };

  // The captain's order page loads its table from the server, so the dishes go back once that is done.
  const tablePage = captain && request.table ? `/order/table/${encodeURIComponent(request.table)}` : null;
  // Unlike `useParams`, `matchPath` does not decode, and the tables page links to the plain name.
  const openTable = matchPath('/order/table/:table', pathname)?.params.table;
  const table = request.table ?? '';
  const onTablePage = Boolean(openTable) && [table, encodeURI(table), encodeURIComponent(table)].includes(openTable!);
  const putDishesBack = () => {
    if (!tablePage) navigate('/register');
    putBack(pending);
    usePOSStore.getState().setPendingSend(null);
  };

  const help = pending.refused ? 'refused_help' : step === 'repeat' ? 'check_help' : step === 'look' ? 'look_help' : 'stop_help';

  return (
    <div role="alert" className="flex-shrink-0 border-b border-warning-tint-border bg-warning-tint px-4 py-3 text-foreground">
      <div className="flex flex-wrap items-center gap-3">
        <TriangleAlert className="h-5 w-5 flex-shrink-0" aria-hidden />
        <div className="min-w-60 flex-1 text-sm">
          <p className="text-base font-semibold">{t(pending.refused ? 'unconfirmed_send.refused_title' : 'unconfirmed_send.title')}</p>
          {pending.refused && pending.detail && <p className="text-base">{pending.detail}</p>}
          <p className="max-h-20 overflow-y-auto">
            {/* Each part keeps its own direction, or Arabic swaps the table number and the first quantity. */}
            {request.table && (
              <>
                <bdi>
                  {t('pos_ui.table')} <bdi>{request.table}</bdi>:
                </bdi>{' '}
              </>
            )}
            {request.items.map((item, index) => (
              <Fragment key={index}>
                {index > 0 && ', '}
                <bdi>
                  {item.qty} × <bdi>{item.item_name}</bdi>
                </bdi>
              </Fragment>
            ))}
          </p>
          <p>{t(`unconfirmed_send.${help}`)}</p>
          {!pending.refused && pending.detail && <p className="text-muted-foreground">{pending.detail}</p>}
        </div>
        {pending.refused && (
          <>
            {tablePage && !onTablePage ? (
              <Button size="touch" variant="outline" className={MAIN} onClick={() => navigate(tablePage)}>
                {t('unconfirmed_send.open_table', { table: request.table! })}
              </Button>
            ) : (
              <Button size="touch" variant="outline" className={MAIN} onClick={putDishesBack} disabled={orderLoading || (Boolean(tablePage) && selectedTable !== request.table)}>
                {t('unconfirmed_send.put_back')}
              </Button>
            )}
            <Button size="touch" variant="outline" onClick={leave}>
              {t('unconfirmed_send.discard')}
            </Button>
          </>
        )}
        {!pending.refused && step === 'repeat' && (
          <Button size="touch" variant="outline" className={MAIN} onClick={sendAgain} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('unconfirmed_send.check_again')}
          </Button>
        )}
        {!pending.refused && step !== 'repeat' && (
          <Button size="touch" variant="outline" onClick={openOrders} disabled={busy}>
            {t('unconfirmed_send.open_orders')}
          </Button>
        )}
        {!pending.refused && step === 'look' && looked && (
          <Button size="touch" variant="outline" className={MAIN} onClick={sendAgain} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('unconfirmed_send.send_again')}
          </Button>
        )}
        {!pending.refused && (step === 'stop' || (step === 'look' && looked)) && (
          <Button size="touch" variant="outline" onClick={leave} disabled={busy}>
            {t('unconfirmed_send.leave')}
          </Button>
        )}
      </div>
    </div>
  );
}
