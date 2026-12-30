import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { initI18n, applyDocumentLocale, t } from './i18n';
import { formatCurrency } from '@ury/core';
import { Button } from '@ury/ui';
import LoyaltyRedeemPanel from './components/LoyaltyRedeemPanel';
import { LoyaltyError, type PosLoyaltyApi } from './lib/pos-loyalty-api';

const q = new URLSearchParams(location.search);
const lang = q.get('lang') || 'en';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api: PosLoyaltyApi = {
  lookup: async (phone) => { await sleep(50); return phone.endsWith('0000') ? { found: false } : phone.endsWith('1111')
    ? { found: true, customer: 'C2', member_id: 'M2', name: 'Omar Haddad', tier: 'URYSQ-SILVER', has_points: false }
    : { found: true, customer: 'C1', member_id: 'M1', name: 'Asha Menon', tier_name: 'Platinum', has_points: true }; },
  enrol: async () => { await sleep(50); throw new LoyaltyError('OPTED_OUT', ''); },
  status: async () => ({ applied: false }),
  sendCode: async () => ({ sent: true, channel: 'whatsapp', expires_in: 300 }),
  verifyCode: async () => ({ ok: true, redeem_token: 't', balance: 800, point_value: 0.5, currency: 'AED', min_points: 100, max_points: 600, step: 50 }),
  applyPoints: async (_t, points) => ({ ok: true, discount_amount: points * 0.5, hold_id: 'H1' }),
  removePoints: async () => ({ ok: true }),
} as PosLoyaltyApi;

function Harness() {
  const [active, setActive] = useState(false);
  return (
    <div className="mx-auto max-w-md p-6">
      <LoyaltyRedeemPanel invoice="INV-1" currency="AED" billTotal={500} api={api}
        onCustomer={() => {}} onDiscount={() => {}} onPayload={() => {}} onActiveChange={setActive} />
      {active && <p className="mb-2 text-center text-sm font-medium text-amber-700">{t('payment.finish_loyalty')}</p>}
      <Button className="w-full" disabled={active} variant={active ? 'secondary' : 'default'}>
        {t('payment.pay_button', { amount: formatCurrency(500, 'AED') })}
      </Button>
    </div>
  );
}
initI18n(lang).then(() => { applyDocumentLocale(); createRoot(document.getElementById('root')!).render(<Harness />); });
