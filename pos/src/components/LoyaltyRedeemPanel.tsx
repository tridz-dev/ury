import React, { useEffect, useRef, useState } from 'react';
import { CircleAlert, Gift, X, Check, Loader2 } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, Checkbox, Input, selectedClass } from '@ury/ui';
import { t } from '../i18n';
import {
  LEGACY_CAPABILITIES,
  LoyaltyError,
  loyaltyConfig,
  maxRedeemable,
  posLoyaltyApi,
  tierLabel,
  type LoyaltyCapabilities,
  type LoyaltyErrorCode,
  type LoyaltyMember,
  type LoyaltyWallet,
  type PosLoyaltyApi,
} from '../lib/pos-loyalty-api';

const CODE_LENGTH = 6;
/** Stays selected under the pointer: the outline button changes colour on hover. */
const SELECTED = `${selectedClass} hover:border-primary hover:bg-primary-tint hover:text-primary`;

type Step = 'closed' | 'phone' | 'enrol' | 'member' | 'code' | 'redeem' | 'applied';

/** Steps where the cashier is part-way through loyalty: Pay waits until they finish or cancel. */
const MID_FLOW: Step[] = ['enrol', 'member', 'code', 'redeem'];

export interface LoyaltyApplication {
  points: number;
  /** Money the points pay (tender) or take off the bill (discount). */
  amount: number;
  mode: 'tender' | 'discount';
  hold_id: string | null;
}

/** What the sheet opens on. It has no effect on points already used, or on a member the cashier is half way with. */
export interface LoyaltyStart {
  mode: 'find' | 'member' | 'enrol';
  phone: string;
  /** The guest's name, to enrol with. */
  name: string;
  member: LoyaltyMember | null;
}

interface LoyaltyRedeemPanelProps {
  invoice: string;
  /** The bill's currency (POS profile / invoice); every amount in the panel is shown in it. */
  currency?: string | null;
  /** Bill total before any discount; caps the points that can be used. */
  billTotal: number;
  disabled?: boolean;
  api?: PosLoyaltyApi;
  /** What the provider supports (frappe.boot.ury_pos_loyalty.capabilities); every unsupported step is hidden. */
  capabilities?: LoyaltyCapabilities;
  /** The member's customer is put on the bill so the sale earns points. */
  onCustomer: (customer: string, name?: string | null) => void;
  /** Discount the server put on the draft invoice (0 = removed). May reload the invoice; the panel waits for it. */
  onDiscount: (amount: number) => void | Promise<void>;
  /** The customer the bill is for now: an answer that comes after it changed is dropped. */
  customer?: string;
  /** Points paid as a payment line on the draft (0 = removed): the dialog reads the amount due again. */
  onTender?: (amount: number) => void | Promise<void>;
  /** Data for make_invoice's extension_payload (undefined clears the key, null tells the server to drop any hold). */
  onPayload: (payload: unknown) => void;
  /** True while loyalty is mid-flow (member found, entering a code or choosing points, not yet applied). */
  onActiveChange?: (active: boolean) => void;
  /** Cancel loyalty: the panel was reset without using points; the parent puts the bill's original customer back. */
  onCancel?: () => void;
  /** Shown in a side sheet, which has the heading, the close button and the button that opens it. */
  sheet?: {
    /** null while it is closed. */
    start: LoyaltyStart | null;
    /** Points were applied, or the cashier chose to go on without them. */
    onDone: () => void;
    onBusy: (busy: boolean) => void;
    /** The member on this bill and the number they were found with, for the block that opens the sheet. */
    onMember: (member: LoyaltyMember | null, phone: string) => void;
    onApplied: (applied: LoyaltyApplication | null) => void;
    /** The bill was asked for its points: the phone of the member on it, or null when there is none or no answer. */
    onStatus: (phone: string | null) => void;
  };
}

const errorKey: Record<LoyaltyErrorCode, string> = {
  NOT_FOUND: 'loyalty.error_not_member',
  BELOW_MINIMUM: 'loyalty.error_insufficient',
  REDEEM_CAP_EXCEEDED: 'loyalty.error_cap',
  CODE_REQUIRED: 'loyalty.error_token_expired',
  CODE_INVALID: 'loyalty.error_wrong_code',
  PROVIDER_DOWN: 'loyalty.error_unavailable',
  NOT_SUPPORTED: 'loyalty.error_not_supported',
  DISABLED: 'loyalty.error_unavailable',
  NOT_A_MEMBER: 'loyalty.error_not_member',
  WRONG_CODE: 'loyalty.error_wrong_code',
  ATTEMPTS_EXCEEDED: 'loyalty.error_attempts',
  CODE_EXPIRED: 'loyalty.error_code_expired',
  RATE_LIMITED: 'loyalty.error_rate_limited',
  INSUFFICIENT_POINTS: 'loyalty.error_insufficient',
  TOKEN_EXPIRED: 'loyalty.error_token_expired',
  INVALID_PHONE: 'loyalty.error_invalid_phone',
  INVALID_POINTS: 'loyalty.error_invalid_points',
  ORDER_CLOSED: 'loyalty.error_order_closed',
  ORDER_NOT_FOUND: 'loyalty.error_order_not_found',
  SEND_FAILED: 'loyalty.error_send_failed',
  LOYALTY_UNAVAILABLE: 'loyalty.error_unavailable',
  CONSENT_REQUIRED: 'loyalty.error_consent',
  OPTED_OUT: 'loyalty.error_opted_out',
  WRONG_BRANCH: 'loyalty.error_wrong_branch',
  PHONE_SHARED: 'loyalty.error_phone_shared',
  UNKNOWN: 'loyalty.error_unknown',
};

interface PanelError {
  code: LoyaltyErrorCode;
  reason?: string | null;
}

const errorOf = (err: unknown): PanelError =>
  err instanceof LoyaltyError ? { code: err.code, reason: err.reason } : { code: 'UNKNOWN' };
/** CODE_INVALID carries the detail (expired, too many tries) as its reason. */
const CODE_REASONS: Partial<Record<string, LoyaltyErrorCode>> = {
  CODE_EXPIRED: 'CODE_EXPIRED',
  ATTEMPTS_EXCEEDED: 'ATTEMPTS_EXCEEDED',
  WRONG_CODE: 'WRONG_CODE',
};
const digits = (value: string) => value.replace(/\D/g, '');
const CHANNELS: Record<string, string> = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'email' };
const channelName = (channel?: string | null) => (channel ? CHANNELS[channel.toLowerCase()] || channel : 'SMS');

const LoyaltyRedeemPanel: React.FC<LoyaltyRedeemPanelProps> = ({
  invoice,
  currency,
  billTotal,
  disabled = false,
  api = posLoyaltyApi,
  capabilities,
  onCustomer,
  onDiscount,
  onTender,
  onPayload,
  onActiveChange,
  onCancel,
  customer,
  sheet,
}) => {
  const [step, setStep] = useState<Step>('closed');
  const [phone, setPhone] = useState('');
  // Phone of the member the captain attached in Serve (status().phone): the panel starts with it filled in.
  const [billPhone, setBillPhone] = useState('');
  const [member, setMember] = useState<LoyaltyMember | null>(null);
  /** The number the member was asked for, whatever is in the box now. */
  const [memberPhone, setMemberPhone] = useState('');
  // What the page shows now, for an answer that comes later.
  const now = useRef({ phone, invoice, customer });
  now.current = { phone, invoice, customer };
  const [sentVia, setSentVia] = useState<{ channel?: string | null; expires_in?: number | null } | null>(null);
  const [code, setCode] = useState<string[]>(Array(CODE_LENGTH).fill(''));
  const [wallet, setWallet] = useState<LoyaltyWallet | null>(null);
  const [points, setPoints] = useState('');
  const [applied, setApplied] = useState<LoyaltyApplication | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setErrorState] = useState<PanelError | null>(null);
  // The redeem token is single use: after points are removed, using points again needs a new code.
  const [needsNewCode, setNeedsNewCode] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [enrolName, setEnrolName] = useState('');
  const [consent, setConsent] = useState(false);
  // Member kept on the bill after "Continue without points" (shown on the collapsed button).
  const [kept, setKept] = useState<LoyaltyMember | null>(null);
  const setError = (code: LoyaltyErrorCode | null) => setErrorState(code ? { code } : null);
  const caps = capabilities ?? loyaltyConfig()?.capabilities ?? LEGACY_CAPABILITIES;
  const needsCode = caps.redeem_requires_code;
  const cashierSends = caps.code_channels.includes('pos');
  const codeRefs = useRef<Array<HTMLInputElement | null>>([]);
  const phoneRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === 'phone') phoneRef.current?.focus();
  }, [step]);

  useEffect(() => {
    onActiveChange?.(MID_FLOW.includes(step));
  }, [step, onActiveChange]);

  const start = sheet?.start;
  useEffect(() => {
    if (!start || step === 'applied') return;
    if (start.mode === 'find') {
      if (step !== 'phone') reset();
      setPhone(start.phone || billPhone);
      setStep('phone');
      return;
    }
    if (!['closed', 'phone', 'enrol'].includes(step)) return; // go on where the cashier left
    setError(null);
    const number = start.member && start.member === kept ? memberPhone : start.phone;
    if (number) setPhone(number);
    if (start.mode === 'enrol') {
      setEnrolName(start.name);
      setStep('enrol');
      return;
    }
    if (!start.member) return setStep('phone');
    setMember(start.member);
    setMemberPhone(number);
    if (start.member.customer) onCustomer(start.member.customer, start.member.name);
    setStep('member');
    // One tap is enough where nothing is left to ask. After points were taken off the cashier chooses again.
    if (start.member.has_points && !needsCode) void openPoints(start.member, number);
    // Only when it opens: finishing or cancelling closes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  const current = member ?? kept;
  const { onBusy, onMember, onApplied, onStatus } = sheet ?? {};
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  useEffect(() => onApplied?.(applied), [applied, onApplied]);
  useEffect(() => {
    onMember?.(current, memberPhone);
  }, [current, memberPhone, onMember]);

  // Reopening the dialog: points may already be on this bill. Restore them (with Remove) instead of starting over.
  useEffect(() => {
    let live = true;
    if (!invoice || !api.status) return onStatus?.(null);
    api.status(invoice).then(
      (s) => {
        if (!live) return;
        onStatus?.(s?.phone || null);
        if (!s?.applied) {
          if (s?.phone) {
            setBillPhone(s.phone);
            setPhone((prev) => prev || s.phone || '');
          }
          return;
        }
        const restored: LoyaltyMember = {
          found: true, customer: s.customer, member_id: s.member_id, name: s.name, tier_name: s.tier_name, has_points: true,
        };
        setMember(restored);
        setMemberPhone(s.phone || '');
        const app: LoyaltyApplication = {
          points: Number(s.points) || 0,
          amount: Number(s.amount) || 0,
          mode: s.redeem_mode === 'tender' ? 'tender' : 'discount',
          hold_id: s.hold_id || null,
        };
        setApplied(app);
        onPayload(payloadOf(app, restored));
        setStep('applied');
        void notify(app.mode, app.amount);
      },
      () => live && onStatus?.(null), // older servers without status(): start fresh
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice]);

  // The boxes are disabled while checking; put the cursor back on the first empty box once they are editable again.
  useEffect(() => {
    if (step !== 'code' || busy) return;
    const empty = codeRefs.current.findIndex((el) => el && !el.value);
    codeRefs.current[empty < 0 ? 0 : empty]?.focus();
  }, [step, busy]);

  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setErrorState(errorOf(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  /** make_invoice's claim: a tender provider re-checks the points; a provider with holds checks its hold. */
  const payloadOf = (app: LoyaltyApplication, m: LoyaltyMember | null) =>
    app.mode === 'tender'
      ? { points: app.points, customer: m?.customer ?? null }
      : { hold_id: app.hold_id, points: app.points, member_id: m?.member_id ?? null };

  const notify = (mode: 'tender' | 'discount', amount: number) =>
    mode === 'tender' ? onTender?.(amount) : onDiscount(amount);

  const reset = () => {
    setStep('closed');
    setPhone(billPhone);
    setMember(null);
    setSentVia(null);
    setCode(Array(CODE_LENGTH).fill(''));
    setWallet(null);
    setPoints('');
    setError(null);
    setNotFound(false);
    setEnrolName('');
    setConsent(false);
  };

  /** Cancel loyalty: forget the member and put the bill's customer back. */
  const cancel = () => {
    reset();
    setKept(null);
    onCancel?.();
    sheet?.onDone();
  };

  /** The guest gives another number: the bill's customer comes back until that member is found. */
  const otherNumber = () => {
    reset();
    setKept(null);
    onCancel?.();
    setPhone('');
    setStep('phone');
  };

  /** Continue without points: the member stays on the bill and the sale earns. */
  const finish = () => {
    const m = member;
    const ph = phone;
    reset();
    setKept(m);
    setPhone(ph);
    sheet?.onDone();
  };

  /** For an answer about `asked`: false once the number, the bill or its customer is another one. */
  const stillAsked = (asked: string) => {
    const before = now.current;
    return () =>
      now.current.phone.replace(/[^\d+]/g, '') === asked &&
      now.current.invoice === before.invoice &&
      now.current.customer === before.customer;
  };

  const lookup = async () => {
    const clean = phone.replace(/[^\d+]/g, '');
    if (clean.length < 6 || busy) return;
    const valid = stillAsked(clean);
    const found = await run(() => api.lookup(clean));
    if (!found || !valid()) return;
    if (!found.found) {
      setNotFound(true);
      return;
    }
    setMember(found);
    setMemberPhone(clean);
    if (found.customer) onCustomer(found.customer, found.name);
    setNeedsNewCode(false);
    setStep('member');
  };

  const enrol = async () => {
    const name = enrolName.trim();
    if (!name || (caps.consent_required && !consent) || busy) return;
    const clean = phone.replace(/[^\d+]/g, '');
    const valid = stillAsked(clean);
    const done = await run(() => api.enrol(clean, name));
    if (!done || !valid()) return;
    let m: LoyaltyMember = {
      found: true, customer: done.customer, member_id: done.member_id, name, tier_name: done.tier_name, has_points: false,
    };
    if (done.already_member) {
      // Already enrolled (e.g. through the app): look them up again so points can be used.
      const again = await run(() => api.lookup(clean));
      if (!valid()) return;
      if (again?.found) m = again;
    }
    setMember(m);
    setMemberPhone(clean);
    if (done.customer) onCustomer(done.customer, m.name);
    setNotFound(false);
    setNeedsNewCode(false);
    setStep('member');
  };

  const enterCode = () => {
    setError(null);
    setSentVia(null);
    setCode(Array(CODE_LENGTH).fill(''));
    setStep('code');
  };

  const sendCode = async () => {
    const sent = await run(() => api.sendCode(phone.replace(/[^\d+]/g, '')));
    if (!sent) return;
    setSentVia(sent);
    setNeedsNewCode(false);
    setCode(Array(CODE_LENGTH).fill(''));
    setStep('code');
  };

  /** No code step: read the member's points for this bill and go straight to choosing them. */
  const openPoints = async (of = member, number = phone) => {
    const result = await run(() => api.quote(invoice, number.replace(/[^\d+]/g, ''), null, of?.customer ?? null));
    if (!result) return;
    setWallet(result);
    setPoints('');
    setStep('redeem');
  };

  const verify = async (value: string) => {
    const result = await run(() => api.quote(invoice, phone.replace(/[^\d+]/g, ''), value, member?.customer ?? null));
    if (!result) {
      setCode(Array(CODE_LENGTH).fill(''));
      return;
    }
    setWallet(result);
    setPoints(''); // the cashier picks the amount; never prefill the maximum
    setStep('redeem');
  };

  const setCodeFrom = (index: number, raw: string) => {
    const chars = digits(raw).split('');
    if (!chars.length) {
      const next = [...code];
      next[index] = '';
      setCode(next);
      return;
    }
    const next = [...code];
    let i = index;
    for (const c of chars) {
      if (i >= CODE_LENGTH) break;
      next[i++] = c;
    }
    setCode(next);
    if (i < CODE_LENGTH) codeRefs.current[i]?.focus();
    const joined = next.join('');
    if (joined.length === CODE_LENGTH && !busy) void verify(joined);
  };

  const onCodeKey = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !code[index] && index > 0) {
      const next = [...code];
      next[index - 1] = '';
      setCode(next);
      codeRefs.current[index - 1]?.focus();
      e.preventDefault();
    } else if (e.key === 'ArrowLeft' && index > 0) codeRefs.current[index - 1]?.focus();
    else if (e.key === 'ArrowRight' && index < CODE_LENGTH - 1) codeRefs.current[index + 1]?.focus();
  };

  // The bill's currency first; the server's (site default) only when the dialog gave none.
  const money = (amount: number) => formatCurrency(amount, currency || wallet?.currency || undefined);
  const max = wallet ? maxRedeemable(wallet, billTotal) : 0;
  const canRedeem = max > 0 && max >= (wallet?.min_points || 0);
  const stepSize = Math.max(1, Math.floor(wallet?.step || 1));
  const down = (n: number) => n - (n % stepSize);
  const pointsNum = Math.floor(Number(points) || 0);
  const pointsValid =
    !!wallet && pointsNum > 0 && pointsNum >= (wallet.min_points || 0) && pointsNum <= max && pointsNum % stepSize === 0;
  const preview = wallet ? pointsNum * wallet.point_value : 0;
  // Quick amounts: the minimum, a quarter, a half and the most usable on this bill; each must be within the limits.
  const quickMin = Math.max(1, wallet?.min_points || 0);
  const quick = (
    [
      ...(wallet?.min_points ? [{ key: 'min', label: t('loyalty.quick_min', { n: quickMin }), value: quickMin }] : []),
      { key: '25', label: '25%', value: down(Math.floor(max * 0.25)) },
      { key: '50', label: '50%', value: down(Math.floor(max * 0.5)) },
      { key: 'max', label: t('loyalty.max_usable', { n: max }), value: max },
    ] as Array<{ key: string; label: string; value: number }>
  ).filter((q, i, all) => q.value >= quickMin && q.value <= max && all.findIndex((o) => o.value === q.value) === i);

  const apply = async () => {
    if (!wallet || !pointsValid || busy) return;
    const result = await run(() => api.apply(invoice, pointsNum, wallet.redeem_token ?? null, member?.customer ?? null));
    if (!result) return;
    const app: LoyaltyApplication = {
      points: Number(result.points) || pointsNum,
      amount: Number(result.amount) || 0,
      mode: result.redeem_mode,
      hold_id: result.hold_id ?? null,
    };
    setApplied(app);
    onPayload(payloadOf(app, member));
    setWallet(null); // a redeem token is single use
    setStep('applied');
    await run(async () => notify(app.mode, app.amount));
    sheet?.onDone();
  };

  const remove = async () => {
    const ok = await run(() => api.remove(invoice));
    if (!ok) return;
    const mode = applied?.mode ?? 'discount';
    setApplied(null);
    onPayload(null); // tell make_invoice explicitly: no points on this bill
    setWallet(null);
    setPoints('');
    setCode(Array(CODE_LENGTH).fill(''));
    setNeedsNewCode(needsCode);
    setStep(member ? 'member' : 'closed');
    await run(async () => notify(mode, 0));
  };

  const memberCard = member && (
    <div
      className="flex items-center gap-3 rounded-lg border border-primary-tint-border bg-primary-tint px-3 py-3"
      data-testid="loyalty-member"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground" aria-hidden="true">
        <Gift className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-2 text-base font-semibold text-foreground">
          <span className="truncate">{member.name || member.member_id}</span>
          {caps.tiers && tierLabel(member) && (
            <span className="shrink-0 rounded-full border border-warning-tint-border bg-warning-tint px-2 py-0.5 text-xs font-semibold text-warning-700" data-testid="loyalty-tier">
              {tierLabel(member)}
            </span>
          )}
        </p>
        <p className="text-sm text-muted-foreground" dir="ltr"><span className="block rtl:text-right">{phone}</span></p>
      </div>
      <span
        className={`flex shrink-0 items-center gap-1.5 text-sm font-semibold ${member.has_points ? 'text-success-700' : 'text-muted-foreground'}`}
        data-testid="loyalty-has-points"
      >
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${member.has_points ? 'bg-success' : 'bg-muted-foreground'}`} />
        {member.has_points ? t('loyalty.has_points') : t('loyalty.no_points')}
      </span>
    </div>
  );

  const minPoints = wallet?.min_points || 0;
  const errorText = (e: PanelError) => {
    if ((e.code === 'BELOW_MINIMUM' || (e.code === 'INSUFFICIENT_POINTS' && e.reason === 'BELOW_MINIMUM')) && minPoints > 0) {
      return t('loyalty.error_below_minimum', { n: minPoints });
    }
    if (e.code === 'INSUFFICIENT_POINTS' && e.reason === 'REDEEM_CAP_EXCEEDED') return t('loyalty.error_cap');
    const detail = e.code === 'CODE_INVALID' && e.reason ? CODE_REASONS[e.reason] : undefined;
    return t(errorKey[detail ?? e.code]);
  };
  // Where the member can get a code, from the provider's channels (no app or WhatsApp copy when it has none).
  const sources = [
    caps.code_channels.includes('app') && t('loyalty.source_app'),
    caps.code_channels.includes('whatsapp') && t('loyalty.source_whatsapp'),
    cashierSends && t('loyalty.source_pos'),
  ].filter(Boolean) as string[];
  const askCode = sources.length
    ? t('loyalty.ask_code_from', {
        sources: sources.length > 1 ? `${sources.slice(0, -1).join(', ')}, ${t('loyalty.source_or')} ${sources[sources.length - 1]}` : sources[0],
      })
    : t('loyalty.ask_code_generic');
  const errorLine = error && (
    <p
      role="alert"
      className="flex items-center gap-2 rounded-md border border-destructive-tint-border bg-destructive-tint px-3 py-2 text-sm font-medium text-destructive-700"
      data-testid="loyalty-error"
    >
      <CircleAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
      {errorText(error)}
    </p>
  );

  const cancelFooter = (
    <div className="flex justify-end border-t border-border pt-3">
      <Button type="button" variant="ghost" size="touch" onClick={cancel} disabled={busy} data-testid="loyalty-cancel">
        {t('loyalty.cancel')}
      </Button>
    </div>
  );

  if (step === 'closed') {
    if (sheet) return null;
    return (
      <div className="mb-6">
        <Button
          variant="outline"
          className="w-full justify-center gap-2"
          onClick={() => {
            if (kept) {
              setMember(kept);
              setStep('member');
            } else setStep('phone');
          }}
          disabled={disabled}
          data-testid="loyalty-open"
        >
          <Gift className="h-4 w-4" />
          {kept ? t('loyalty.button_member', { name: kept.name || kept.member_id || '' }) : t('loyalty.button')}
        </Button>
      </div>
    );
  }

  return (
    <section
      className={sheet ? 'space-y-4' : 'mb-6 space-y-3 rounded-lg border border-border p-4'}
      aria-label={t('loyalty.title')}
      data-testid="loyalty-panel"
    >
      {!sheet && <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-lg font-semibold">
          <Gift className="h-5 w-5 text-primary" />
          {t('loyalty.title')}
        </h3>
        {step !== 'applied' && (
          <Button variant="ghost" size="icon" className="p-1" onClick={cancel} aria-label={t('loyalty.close')} disabled={busy}>
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>}

      {step === 'phone' && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void lookup();
          }}
        >
          <label className="block text-sm font-medium text-foreground" htmlFor="loyalty-phone">{t('loyalty.phone_label')}</label>
          <div className="flex gap-2">
            <Input
              id="loyalty-phone"
              ref={phoneRef}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              dir="ltr"
              placeholder={t('loyalty.phone_placeholder')}
              value={phone}
              readOnly={busy}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                setPhone(e.target.value);
                setError(null);
                setNotFound(false);
              }}
              size="lg"
              className="flex-1"
            />
            <Button type="submit" variant="accent" size="lg" disabled={busy || phone.replace(/[^\d+]/g, '').length < 6}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('loyalty.find')}
            </Button>
          </div>
          {errorLine}
          {notFound && (
            <div className="flex items-center justify-between gap-3 rounded-md bg-muted px-3 py-2" data-testid="loyalty-not-found">
              <p className="text-sm text-foreground">{caps.enrol ? t('loyalty.not_member_enrol') : t('loyalty.error_not_member')}</p>
              {caps.enrol && (
                <Button type="button" variant="outline" size="touch" onClick={() => setStep('enrol')} data-testid="loyalty-enrol-open">
                  {t('loyalty.enrol')}
                </Button>
              )}
            </div>
          )}
        </form>
      )}

      {step === 'enrol' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void enrol();
          }}
          data-testid="loyalty-enrol"
        >
          <p className="text-sm text-foreground">
            {t('loyalty.enrol_intro')} <span className="font-medium text-foreground" dir="ltr">{phone}</span>
          </p>
          <label className="block text-sm font-medium text-foreground" htmlFor="loyalty-enrol-name">{t('loyalty.enrol_name')}</label>
          <Input
            id="loyalty-enrol-name"
            size="lg"
            autoComplete="off"
            autoFocus
            value={enrolName}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEnrolName(e.target.value)}
            data-testid="loyalty-enrol-name"
          />
          {caps.consent_required && (
          <label className="flex items-start gap-2 text-sm text-foreground">
            <Checkbox
              size="sm"
              className="mt-0.5"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              data-testid="loyalty-enrol-consent"
            />
            <span>{t('loyalty.enrol_consent')}</span>
          </label>
          )}
          {errorLine}
          <Button type="submit" variant="accent" size="lg" className="w-full" disabled={busy || !enrolName.trim() || (caps.consent_required && !consent) || error?.code === 'OPTED_OUT'} data-testid="loyalty-enrol-submit">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('loyalty.enrol_submit')}
          </Button>
          {cancelFooter}
        </form>
      )}

      {step === 'member' && (
        <div className="space-y-3">
          {memberCard}
          <p className="text-sm text-muted-foreground">{t('loyalty.customer_set')}</p>
          {needsNewCode && <p className="text-sm text-foreground" data-testid="loyalty-new-code">{t('loyalty.new_code_needed')}</p>}
          {errorLine}
          {member?.has_points && needsCode ? (
            <>
              <p className="text-sm text-foreground" data-testid="loyalty-ask-code">{askCode}</p>
              <div className="flex gap-2">
                {cashierSends && (
                  <Button variant="accent" size="lg" className="flex-1" onClick={() => void sendCode()} disabled={busy} data-testid="loyalty-send-code">
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('loyalty.send_code')}
                  </Button>
                )}
                <Button variant={cashierSends ? 'outline' : 'accent'} size="lg" className="flex-1" onClick={enterCode} disabled={busy} data-testid="loyalty-enter-code">
                  {t('loyalty.enter_code')}
                </Button>
              </div>
            </>
          ) : member?.has_points ? (
            <Button variant="accent" size="lg" className="w-full" onClick={() => void openPoints()} disabled={busy} data-testid="loyalty-use-points">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('loyalty.use_points')}
            </Button>
          ) : (
            <p className="text-sm text-foreground" data-testid="loyalty-earn-only">{t('loyalty.earn_only')}</p>
          )}
          <div className="space-y-2 border-t border-border pt-4">
            <Button variant="outline" size="lg" className="w-full" onClick={finish} disabled={busy} data-testid="loyalty-done">
              {t('loyalty.continue_without')}
            </Button>
            <div className="flex justify-between gap-2">
              {sheet && (
                <Button variant="ghost" size="touch" onClick={otherNumber} disabled={busy} data-testid="loyalty-other-number">
                  {t('loyalty.other_number')}
                </Button>
              )}
              <Button variant="ghost" size="touch" className="ms-auto" onClick={cancel} disabled={busy} data-testid="loyalty-cancel">{t('loyalty.cancel')}</Button>
            </div>
          </div>
        </div>
      )}

      {step === 'code' && (
        <div className="space-y-3">
          {memberCard}
          {sentVia ? (
            <p className="text-sm text-foreground" data-testid="loyalty-code-sent">
              {t('loyalty.code_sent', {
                channel: channelName(sentVia.channel),
                minutes: Math.max(1, Math.round((sentVia.expires_in || 300) / 60)),
              })}
            </p>
          ) : (
            <p className="text-sm text-foreground" data-testid="loyalty-ask-code">{askCode}</p>
          )}
          <div className="flex justify-center gap-2" dir="ltr" role="group" aria-label={t('loyalty.code_label')}>
            {code.map((c, i) => (
              <Input
                key={i}
                ref={(el) => {
                  codeRefs.current[i] = el;
                }}
                value={c}
                inputMode="numeric"
                autoComplete={i === 0 ? 'one-time-code' : 'off'}
                aria-label={t('loyalty.code_digit', { n: i + 1 })}
                maxLength={CODE_LENGTH}
                disabled={busy}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCodeFrom(i, e.target.value)}
                onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => onCodeKey(i, e)}
                onPaste={(e: React.ClipboardEvent<HTMLInputElement>) => {
                  e.preventDefault();
                  setCodeFrom(i, e.clipboardData.getData('text'));
                }}
                onFocus={(e: React.FocusEvent<HTMLInputElement>) => e.target.select()}
                size="lg"
                variant={error ? 'error' : 'default'}
                aria-invalid={error ? true : undefined}
                className="h-12 w-11 px-0 text-center text-xl font-semibold tabular-nums"
                data-testid={`loyalty-code-${i}`}
              />
            ))}
          </div>
          {busy && (
            <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('loyalty.verifying')}
            </p>
          )}
          {errorLine}
          <div className="flex justify-between">
            <Button variant="ghost" size="touch" onClick={() => setStep('member')} disabled={busy}>{t('loyalty.back')}</Button>
            {cashierSends && (
              <Button
                variant="ghost"
                size="touch"
                onClick={() => void sendCode()}
                disabled={busy || error?.code === 'ATTEMPTS_EXCEEDED'}
                data-testid="loyalty-resend"
              >
                {sentVia ? t('loyalty.resend') : t('loyalty.send_code')}
              </Button>
            )}
          </div>
          {cancelFooter}
        </div>
      )}

      {step === 'redeem' && wallet && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void apply();
          }}
        >
          {memberCard}
          <div className="flex items-end justify-between gap-3 rounded-lg border border-border bg-card px-panelX py-panelY shadow-sm">
            <div className="min-w-0">
              <p className="text-sm text-muted-foreground">{t('loyalty.balance')}</p>
              <p className="mt-1 text-2xl font-bold leading-none tabular-nums" data-testid="loyalty-balance">
                {t('loyalty.points', { n: wallet.balance })}
              </p>
            </div>
            <div className="shrink-0 text-end">
              <p className="text-sm text-muted-foreground">{t('loyalty.worth')}</p>
              <p className="mt-1 text-lg font-semibold leading-none tabular-nums" dir="ltr">{money(wallet.balance * wallet.point_value)}</p>
            </div>
          </div>
          {!canRedeem ? (
            <p className="rounded-md bg-warning-tint px-3 py-2 text-sm font-medium text-warning-700" data-testid="loyalty-not-enough">
              {t('loyalty.not_enough')} {t('loyalty.continue_to_pay')}
            </p>
          ) : (
          <>
          <label className="block text-sm font-medium text-foreground" htmlFor="loyalty-points">{t('loyalty.points_to_use')}</label>
          <div className="flex gap-2">
            <Input
              id="loyalty-points"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={points}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                setPoints(digits(e.target.value));
                setError(null);
              }}
              size="lg"
              className="flex-1 tabular-nums"
              autoFocus
              placeholder={t('loyalty.points_placeholder')}
              data-testid="loyalty-points"
            />
          </div>
          <div className="grid auto-cols-fr grid-flow-col gap-2" data-testid="loyalty-quick">
            {quick.map((q) => (
              <Button
                key={q.key}
                type="button"
                variant="outline"
                size="lg"
                className={`whitespace-normal px-2 text-sm leading-tight ${pointsNum === q.value && pointsNum > 0 ? SELECTED : 'bg-card'}`}
                aria-pressed={pointsNum === q.value && pointsNum > 0}
                onClick={() => {
                  setPoints(String(q.value));
                  setError(null);
                }}
                data-testid={`loyalty-quick-${q.key}`}
              >
                {q.label}
              </Button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {t('loyalty.limits', { min: wallet.min_points || stepSize, max })}
          </p>
          {stepSize > 1 && (
            <p className="text-sm text-muted-foreground" data-testid="loyalty-step">{t('loyalty.step_hint', { n: stepSize })}</p>
          )}
          </>
          )}
          {errorLine}
          {!canRedeem ? (
            <Button type="button" variant="accent" size="lg" className="w-full" onClick={finish} disabled={busy} data-testid="loyalty-done">
              {t('loyalty.continue_without')}
            </Button>
          ) : (
          <Button type="submit" variant="accent" size="lg" className="w-full" disabled={busy || !pointsValid} data-testid="loyalty-apply">
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : pointsNum > 0 ? (
              t('loyalty.apply', { amount: money(preview) })
            ) : (
              t('loyalty.apply_empty')
            )}
          </Button>
          )}
          {cancelFooter}
        </form>
      )}

      {step === 'applied' && applied && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-success-tint-border bg-success-tint px-panelX py-panelY text-success-700" data-testid="loyalty-applied">
            <span className="flex items-center gap-2 font-medium">
              <Check className="h-5 w-5" aria-hidden="true" />
              {t('loyalty.applied', { n: applied.points })}
            </span>
            <span className="text-xl font-bold tabular-nums" dir="ltr" data-testid="loyalty-applied-amount">
              {applied.mode === 'tender' ? money(applied.amount) : `-${money(applied.amount)}`}
            </span>
          </div>
          {applied.mode === 'tender' && (
            <p className="text-sm text-muted-foreground" data-testid="loyalty-tender-note">{t('loyalty.paid_as_payment')}</p>
          )}
          {member && <p className="text-sm text-muted-foreground">{member.name}{caps.tiers && tierLabel(member) ? ` · ${tierLabel(member)}` : ''}</p>}
          {errorLine}
          <Button variant="outline" size="lg" className="w-full" onClick={() => void remove()} disabled={busy || disabled} data-testid="loyalty-remove">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('loyalty.remove')}
          </Button>
        </div>
      )}
    </section>
  );
};

export default LoyaltyRedeemPanel;
