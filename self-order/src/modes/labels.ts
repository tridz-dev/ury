// EN/AR label keys from ORDERING_SERVICE_MODES.md 9.2 (AR needs native sign-off).
export type Lang = 'en' | 'ar'

const LABELS: Record<Lang, Record<string, string>> = {
  en: {
    'group.dining': 'Eat here',
    'group.takeaway': 'Take away',
    'mode.TABLE': 'At a table',
    'mode.COUNTER': 'Order at the counter',
    'mode.PICKUP': 'Pickup',
    'mode.DELIVERY': 'Delivery',
    'mode.CURBSIDE': 'Curbside',
    'mode.DRIVE_THRU': 'Drive-thru',
    'selector.title': 'How would you like your order?',
    'selector.back': 'Back',
    'selector.change': 'Change',
    'selector.empty': 'Ordering is not available right now.',
    'proof.SCAN_TABLE': 'Scan the code on your table',
    'proof.SCAN_ENTRANCE': 'Scan the code at the entrance',
    'reason.SM_LOCATION_UNPROVEN': 'Needs a scan in the store',
    'reason.SM_DELIVERY_UNAVAILABLE': 'Delivery is not available here',
    'reason.default': 'Not available right now',
  },
  ar: {
    'group.dining': 'تناول هنا',
    'group.takeaway': 'سفري',
    'mode.TABLE': 'على الطاولة',
    'mode.COUNTER': 'اطلب من الكاونتر وتناول هنا',
    'mode.PICKUP': 'استلام',
    'mode.DELIVERY': 'توصيل',
    'mode.CURBSIDE': 'استلام من السيارة',
    'mode.DRIVE_THRU': 'خدمة السيارات',
    'selector.title': 'كيف تريد طلبك؟',
    'selector.back': 'رجوع',
    'selector.change': 'تغيير',
    'selector.empty': 'الطلب غير متاح حاليا.',
    'proof.SCAN_TABLE': 'امسح الرمز على طاولتك',
    'proof.SCAN_ENTRANCE': 'امسح الرمز عند المدخل',
    'reason.SM_LOCATION_UNPROVEN': 'يتطلب المسح داخل المتجر',
    'reason.SM_DELIVERY_UNAVAILABLE': 'التوصيل غير متاح هنا',
    'reason.default': 'غير متاح حاليا',
  },
}

export function t(key: string, lang: Lang = 'en'): string {
  return LABELS[lang][key] ?? LABELS.en[key] ?? key
}

export function reasonLabel(reason: string | null | undefined, lang: Lang = 'en'): string {
  const key = `reason.${reason ?? 'default'}`
  return key in LABELS.en ? t(key, lang) : t('reason.default', lang)
}

export function dir(lang: Lang): 'rtl' | 'ltr' {
  return lang === 'ar' ? 'rtl' : 'ltr'
}

export const LABEL_KEYS = Object.keys(LABELS.en)
export const AR_KEYS = Object.keys(LABELS.ar)
