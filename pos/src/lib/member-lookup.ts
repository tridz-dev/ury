/**
 * Member lookup is optional: URY has no member directory of its own.
 *
 * An installed app provides it with the standard Frappe `extend_bootinfo` hook,
 * which runs for signed-in users when the POS page is served:
 *
 *   # hooks.py of the app
 *   extend_bootinfo = "my_app.boot.extend"
 *
 *   # my_app/boot.py
 *   def extend(bootinfo):
 *       bootinfo.ury_member_lookup = {"identify": "my_app.api.identify_member"}
 *
 * `identify` is a whitelisted POST method. It gets `card_token` or `phone`, and
 * `order` (POS Invoice name) when the member is attached to an order. It returns
 * `{member_ref, display_name?, tier?, phone_masked?}`, or
 * `{error: {code, message, details: {reason}}}`; codes NOT_FOUND and RATE_LIMITED and
 * reasons card_token_used and phone_needs_staff have their own texts.
 *
 * Without the key the POS shows no "Attach member" action.
 */
export function memberIdentifyMethod(): string | null {
  const boot = (window as unknown as { frappe?: { boot?: { ury_member_lookup?: { identify?: unknown } } } }).frappe?.boot;
  const method = boot?.ury_member_lookup?.identify;
  return typeof method === 'string' && /^[\w.]+$/.test(method) ? method : null;
}
