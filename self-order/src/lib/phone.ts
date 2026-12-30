/**
 * Normalise a typed phone number to E.164 (`+<country><number>`, 8 to 15
 * digits). Returns null when it cannot be made into one.
 *
 * - `+966 55 123 4567` and `00966551234567` keep their country code.
 * - A national number (`055 123 4567`) needs `defaultDialCode` (digits only,
 *   e.g. "966"); a single leading zero is dropped. Without a default code a
 *   national number is rejected rather than guessed.
 */
export function toE164(input: string, defaultDialCode = ''): string | null {
  const trimmed = input.trim()
  if (!trimmed || /[^\d\s()+\-.]/.test(trimmed)) return null
  let digits = trimmed.replace(/\D/g, '')
  if (!digits) return null

  if (trimmed.startsWith('+')) {
    // plus sign already present
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2)
  } else {
    const dial = defaultDialCode.replace(/\D/g, '')
    if (!dial) return null
    digits = dial + digits.replace(/^0/, '')
  }
  if (digits.startsWith('0') || digits.length < 8 || digits.length > 15) return null
  return `+${digits}`
}
