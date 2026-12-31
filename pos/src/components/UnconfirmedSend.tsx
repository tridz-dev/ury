import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Loader2, TriangleAlert } from 'lucide-react';
import { Button, showToast } from '@ury/ui';
import { itemsNotSentToKitchen, parseFrappeError } from '@ury/core';
import { t } from '../i18n';
import { usePOSStore } from '../store/pos-store';
import { paymentPath, type PaymentRouteState } from '../lib/payment-route';
import { pendingSendStep, type PendingSend } from '../lib/pending-send';
import { holdsDishes, sendOrder, type SendResult } from '../lib/send-order';
import { useRootStore, type RootState } from '../store/root-store';

/**
 * Stays on every page while a sent order has no clear answer: what was sent, and the one way to settle it.
 * Also after a page reload, which loses the register but not the request.
 */
export default function UnconfirmedSend() {
  const pending = usePOSStore((state) => state.pendingSend);
  const user = useRootStore((state: RootState) => state.user?.name);
  const navigate = useNavigate();
  const captain = /^\/order(\/|$)/.test(useLocation().pathname);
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

  if (!pending?.unclear) return null;
  const { request } = pending;
  const step = pendingSendStep(pending, user, Math.max(now, pending.at));

  const settle = (sent: PendingSend, result: SendResult) => {
    const store = usePOSStore.getState();
    if (result.kind === 'refused') {
      // The dishes come back as they were sent, to be changed or sent again.
      if (!holdsDishes(sent.request)) usePOSStore.setState(sent.cart);
      const reason = result.error ? parseFrappeError(result.error, '') : '';
      showToast.error([t('unconfirmed_send.refused'), reason].filter(Boolean).join(' '), { autoClose: false });
      if (!captain) navigate('/register');
    }
    if (result.kind !== 'saved') return;
    if (holdsDishes(sent.request)) store.resetOrderState();
    const notSent = itemsNotSentToKitchen(result.reply);
    const bill = (result.reply as { name?: string }).name;
    if (sent.intent === 'pay' && bill && !captain) {
      // The payment page names the dishes no kitchen received.
      navigate(paymentPath(bill), { state: { from: '/register', notSentToKitchen: notSent } satisfies PaymentRouteState });
    } else if (notSent.length) {
      showToast.warning(t('success.not_sent_to_kitchen', { items: notSent.join(', ') }), { autoClose: false });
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
    const sent = holdsDishes(request);
    store.setPendingSend(null);
    if (sent) store.resetOrderState();
  };

  const help = step === 'repeat' ? 'check_help' : step === 'look' ? 'look_help' : 'stop_help';

  return (
    <div role="alert" className="flex-shrink-0 border-b border-warning-tint-border bg-warning-tint px-4 py-3 text-foreground">
      <div className="flex flex-wrap items-center gap-3">
        <TriangleAlert className="h-5 w-5 flex-shrink-0" aria-hidden />
        <div className="min-w-60 flex-1 text-sm">
          <p className="text-base font-semibold">{t('unconfirmed_send.title')}</p>
          <p className="max-h-20 overflow-y-auto">
            {request.table ? `${t('pos_ui.table')} ${request.table}: ` : ''}
            {request.items.map((item) => `${item.qty} × ${item.item_name}`).join(', ')}
          </p>
          <p>{t(`unconfirmed_send.${help}`)}</p>
          {pending.detail && <p className="text-muted-foreground">{pending.detail}</p>}
        </div>
        {step === 'repeat' && (
          <Button size="touch" onClick={sendAgain} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('unconfirmed_send.check_again')}
          </Button>
        )}
        {step !== 'repeat' && (
          <Button size="touch" variant="outline" onClick={openOrders} disabled={busy}>
            {t('unconfirmed_send.open_orders')}
          </Button>
        )}
        {step === 'look' && looked && (
          <Button size="touch" onClick={sendAgain} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('unconfirmed_send.send_again')}
          </Button>
        )}
        {(step === 'stop' || (step === 'look' && looked)) && (
          <Button size="touch" variant="outline" onClick={leave} disabled={busy}>
            {t('unconfirmed_send.leave')}
          </Button>
        )}
      </div>
    </div>
  );
}
