# Reward vouchers at the till

> **Status: proposal.** Nothing described here is built yet. It extends the loyalty provider
> layer (`ury/loyalty`). Comments are welcome, on the open questions most of all.

A guest who swapped points for a reward, or was given one, holds a voucher code. This feature
lets the cashier take that code while billing: scan or type it, see what it is worth on this
bill, apply it and take the rest of the money.

URY does not issue or store vouchers. It asks the active **loyalty provider**, as it already does
for points. A restaurant whose provider has no vouchers, or that has loyalty switched off, sees no
change.

This document has two parts: **using it** (for restaurant teams) and **how it works** (for
developers).

---

## Part 1: Using it

### At the till

The payment screen gets one more line, between Loyalty and Discount:

```
 AMOUNT DUE   105.00
 ------------------------------------
 Pay with     [ Cash ] [ Card ] [ UPI ]
 ------------------------------------
 Loyalty                        Add
 Voucher                        Add
 Discount                       Add
 ------------------------------------
 [ Print bill ]          [ Pay 105.00 ]
```

1. Tap **Voucher**. A side sheet opens with the cursor in the code field.
2. Scan the QR code on the guest's phone, or type the code. A scanner that works as a keyboard
   needs no setup.
3. The sheet shows what the voucher does on this bill. Nothing has changed yet.

```
 Voucher                                     x
 ---------------------------------------------
 Code  [ RW-XXXXXXXXXX              ] [ Check ]

 25.00 off your meal
 Member         Sara M.
 Valid until    31 March
 Takes off      25.00
 Left to pay    78.75   (with tax)

 The rest of a voucher is not kept or paid out.
 ---------------------------------------------
 [ Cancel ]                 [ Use voucher ]
```

4. Tap **Use voucher**. The amount due changes, and the line reads `25.00 off your meal  -25.00`
   with **Remove** next to it.
5. Take the payment. The voucher is used up when the bill closes, not before.

If the bill was already printed, print it again so that the guest sees the new total.

### What a voucher can do

| Voucher | Effect on the bill | Needs |
|---|---|---|
| Amount off | Lowers the food total, never below zero | Food on the bill |
| Free dish | Takes off the price of one listed dish | The dish must be on the bill |
| Free delivery | A second delivery line with a minus | A delivery order with a fee |

- **Free dish:** the cashier adds the dish to the order first, so the kitchen gets its ticket as
  usual. If several listed dishes are on the bill, the cheapest one is free. Paid add-ons stay
  payable.
- **Free delivery:** a voucher may have an upper limit. The guest pays the rest of the fee.
- A reward without a price, such as a better table, cannot be put on a bill.

### Together with other offers

One voucher per bill. The order of calculation is fixed, so every screen shows the same total:

1. Offers on dishes (Pricing Rules, happy hour)
2. Coupon code
3. Voucher
4. Loyalty points, only for what is left

| Already on the bill | What happens |
|---|---|
| Offers on dishes | Kept. The voucher counts on the lowered prices |
| Coupon | Kept. The voucher takes off at most what is left |
| Points | Kept if they still fit. Otherwise fewer points are used, and the sheet says so |
| A cashier's own discount | Replaced by the voucher, after the cashier agrees. A free delivery voucher leaves it alone |
| Another voucher | Refused. Remove the first one |
| Money already paid online | Refused. The total of a paid bill does not change |

**Example.** Food 100.00, voucher 25.00, tax of 5% added on top:
100.00 - 25.00 = 75.00, plus 3.75 tax = **78.75**.

### Whose voucher is it?

| Customer on the bill | Voucher belongs to | Result |
|---|---|---|
| The member | The same member | Applied |
| The walk-in customer | Any member | The member's name is shown. **Use voucher** also puts the member on the bill, so the visit earns points |
| A member or a named customer | Someone else | Refused, without naming the owner |

### When it does not work

| The cashier sees | What to do |
|---|---|
| We do not know this code. | Check the code with the guest |
| This voucher has been used. | Take the full amount |
| This voucher ran out on 31 March. | Take the full amount |
| This voucher is on another open bill. | Remove it there, or cancel that order |
| This voucher belongs to another member. | Check who is on the bill |
| This voucher is not valid at this branch. | Take the full amount |
| This voucher is not valid for delivery. | Take the full amount |
| The bill must be at least 60.00 for this voucher. | Offer to add something |
| Add the free dish to the order first. | Go back and add the dish |
| There is no delivery fee on this bill. | The guest keeps the voucher |
| Loyalty is not answering. The bill has not changed. | Try again, or take the full amount |

### Changing your mind

| What happens | The voucher |
|---|---|
| **Remove** on the payment screen | Free to use again |
| Order cancelled or deleted before payment | Free to use again |
| Closed bill cancelled | Free to use again |
| Whole bill returned | Free to use again. The guest gets back the money they paid, not the voucher's value |
| Part of the bill returned | Stays used. The refund is the share of what was paid |
| Bill split | Stays on the original bill and is priced again. The new bill starts without one |
| Bills merged | Counts once, on the bill that carries it, up to that bill's own total |
| Two bills that both carry a voucher | Cannot be merged until one voucher is removed |
| Dishes added or removed | Priced again. If it is worth nothing now, it goes back to the guest |

### Settings

In **URY Loyalty Settings**. All of them do nothing while loyalty is off.

| Setting | Default | Meaning |
|---|---|---|
| Accept vouchers at the till | Off | Shows the Voucher line, if the provider supports vouchers |
| Role for using vouchers | Empty | Empty: everyone who may take payment |
| Role for removing vouchers | Empty | Empty: the same people. Set `URY Manager` to need a manager |
| Give the voucher back on a full return | On | Off: a returned bill keeps the voucher used |

Minimum bill, branches, end date and which dishes are free belong to the reward and are set in
the loyalty provider.

---

## Part 2: How it works

### What belongs where

| URY (this repository) | The loyalty provider (its own app) |
|---|---|
| The Voucher line and sheet, wording and translations | Issuing codes, their value and rules |
| Provider methods, error codes and API below | Deciding if a code is valid, and its worth |
| Rights, branch check, locking the bill | One bill per code, across tills and apps |
| Calling the provider on pay, cancel, return, split, merge | Hold, use and give back, with retries |
| Never closing a bill on a total the cashier has not seen | Finding the member's Customer |

URY contains no provider name, code format or reward type. The code is an opaque string of up to
140 characters.

**Why the provider layer and not a payment panel?** `ury_payment_panels` lets an app draw its own
panel without a change in URY. But a voucher, points and a cashier's discount all change the same
discount, and two panels that each report "the" discount overwrite each other. Split, merge and
returns have no panel hook either. The provider layer already owns that discount, and its
capabilities already contain an unused `vouchers` flag.

### Life of a voucher

```mermaid
stateDiagram-v2
    [*] --> Free
    Free --> Held: Use voucher
    Held --> Held: bill changed, priced again
    Held --> Free: removed, cancelled, deleted, worth nothing
    Held --> Used: bill closed
    Used --> Free: closed bill cancelled or fully returned
```

```mermaid
sequenceDiagram
    participant C as Cashier
    participant U as URY
    participant P as Provider
    C->>U: check(order, code)
    U->>P: voucher_check
    P-->>C: title, member, amount (nothing changed)
    C->>U: apply(order, code, request_id)
    U->>P: voucher_apply (bill row locked)
    P->>P: hold the code for this bill
    P-->>U: draft saved with the discount
    U-->>C: voucher; the screen reads the totals again
    C->>U: make_invoice
    U->>P: price again, then use up on submit
```

### Provider contract

New methods on `LoyaltyProvider`. They are not abstract: the default raises `NOT_SUPPORTED`, so
existing providers keep working. The till shows the line only when `capabilities().vouchers` is
true **and** the setting is on.

```python
def voucher_check(self, invoice, code: str, ctx: Context) -> Voucher: ...
def voucher_apply(self, invoice, code: str, request_id: str, ctx: Context) -> Voucher: ...
def voucher_remove(self, invoice, ctx: Context) -> None: ...
def voucher_status(self, invoice, ctx: Context) -> Voucher | None: ...

# Lifecycle, no-op by default. Called for every bill while the provider is active.
def on_bill_split(self, source, new_invoice) -> None: ...
def before_bills_merge(self, primary, secondary) -> None: ...   # raise to refuse
def on_invoice_return(self, return_doc, original, full: bool, cancelled: bool) -> None: ...
def on_invoice_delete(self, invoice) -> None: ...
```

`on_invoice_submit` and `on_invoice_cancel` exist and are used as they are.

`Voucher`:

| Field | Type | Meaning |
|---|---|---|
| `title` | text | In the cashier's language |
| `amount` | money | Taken off this bill |
| `applies_to` | `bill`, `item`, `delivery_fee` | What it pays for |
| `item_code` | text or null | The free dish |
| `code_hint` | text | Last four characters, for screens, logs and receipts |
| `member_name` | text or null | First name and initial |
| `customer` | text or null | The member's Customer, when one was put on the bill |
| `expires_on` | date or null | |
| `replaces_discount` | true or false | Applying removes the cashier's own discount |
| `points_after` | number or null | Points left on the bill when they had to be lowered |

Rules for a provider:

- `voucher_check` changes nothing and holds nothing.
- `voucher_apply` holds the code for this bill only, writes the discount on the draft and saves it.
  The same `request_id` again gives the same answer and never a second hold.
- If the bill cannot be saved after the code was held, the code is released, also when the process
  dies in between.
- A code has one holder. A second bill gets `VOUCHER_IN_USE`.
- An amount off never makes the bill negative and never counts as money received.
- On submit the voucher is priced for the bill as it is now. If the guest would have to pay more
  than the cashier collected, the submit is refused and the draft shows the new total.
- Network calls made while the bill is locked need a short time limit.
- A held code must be used or freed even when loyalty is switched off later. A provider that holds codes
  does this from its own POS Invoice hooks.

### API

Whitelisted `POST` methods next to the ones for points. A refusal is
`{"ok": false, "error": {"code", "message", "retryable", "reason"?}}`, as today.

| Method | Arguments | Answer |
|---|---|---|
| `ury.loyalty.api.voucher_check` | `order`, `code` | `{ok, voucher}` |
| `ury.loyalty.api.voucher_apply` | `order`, `code`, `request_id`, `replace_discount=0` | `{ok, voucher}` |
| `ury.loyalty.api.voucher_remove` | `order` | `{ok}` |
| `ury.loyalty.api.voucher_status` | `order` | `{ok, voucher}`; `voucher` is null without one |

```json
{
  "ok": true,
  "voucher": {
    "title": "25.00 off your meal",
    "amount": 25.0,
    "applies_to": "bill",
    "item_code": null,
    "code_hint": "K7Q2",
    "member_name": "Sara M.",
    "customer": "CUST-0001",
    "expires_on": "2030-03-31",
    "replaces_discount": false,
    "points_after": null
  }
}
```

After apply and remove the screen calls `get_payment_totals` again. It never works out a total
itself. `make_invoice` needs no new argument: the voucher is on the saved draft, and the screen
leaves the discount arguments out, as it does for points taken as a discount.

New error codes, added to the frozen list in `provider.py`:

| Code | When |
|---|---|
| `VOUCHER_NOT_FOUND` | Unknown code |
| `VOUCHER_USED`, `VOUCHER_EXPIRED` | As named |
| `VOUCHER_IN_USE` | Held by another bill or order |
| `VOUCHER_OTHER_MEMBER` | The bill has another customer |
| `VOUCHER_NOT_HERE` | Not valid at this branch or for this order type; `reason` says which |
| `VOUCHER_BELOW_MINIMUM` | Bill too small; `reason` holds the minimum |
| `VOUCHER_DISH_MISSING` | The free dish is not on the bill |
| `VOUCHER_NO_DELIVERY_FEE` | Nothing to waive |
| `VOUCHER_NO_VALUE` | Takes nothing off this bill |
| `VOUCHER_LIMIT` | The bill already has a voucher |
| `VOUCHER_REPLACES_DISCOUNT` | Send again with `replace_discount=1` |
| `BILL_PART_PAID` | Money was already received for this bill |

`WRONG_BRANCH` (the bill is from another branch), `ORDER_CLOSED`, `RATE_LIMITED` and
`PROVIDER_DOWN` keep their meaning.

### Data

- **No new DocType, and no voucher data in URY.** The code, its member and its state stay with the
  provider. URY gets four fields in URY Loyalty Settings.
- **Amount off and free dish** use the invoice's own discount fields. Tax follows the invoice's
  rules. A voucher is not a payment, so the expected cash at closing does not change.
- **Free dish** is an amount off, not a line at price zero. Quantity, kitchen ticket and stock stay
  as ordered.
- **Free delivery** is a charge line with a minus on the same account as the fee.
- Logs and receipts carry the code hint, never the full code: an unused code works like cash.

### Rights and safety

- Check, apply and remove need a role that may take payment, write access to the bill and the same
  branch. The two role settings can only narrow this.
- A captain who may only look members up sees no Voucher line.
- A voucher is not a cashier's discount: `Enable Discount` and the maximum discount in the POS
  Profile do not apply to it.
- At most 20 checks per minute per user, so that codes cannot be guessed.
- Apply and remove write a log line: user, bill, code hint, amount.

### Failure cases

| Case | Result |
|---|---|
| Two tills use one code at once | One gets it, the other gets `VOUCHER_IN_USE`. Its bill does not change |
| Two tills open the same bill | The bill's row lock puts them in order. The second sees the voucher that is there |
| No answer to apply | The screen asks `voucher_status` first, then repeats with the same `request_id` |
| Provider down at check or apply | `PROVIDER_DOWN`. Bill unchanged, Pay stays available |
| Provider down at Pay | The provider's rule. Recommended: close at the shown total and use the code up later |
| Provider down at cancel, remove or split | The step goes through. The code reads "in use" until the release arrives |
| Code runs out while on a bill | Still honoured, it was applied in time |
| Rules of the reward changed meanwhile | Priced again at Pay. A higher total stops the payment and is shown first |
| Reopened payment screen | `voucher_status` restores the line |
| Loyalty switched off with vouchers on open bills | Those bills close at their saved total. The provider's own hooks use or free the code |
| Provider raises an unexpected error | Logged, answered as `PROVIDER_DOWN`. The till keeps working |

### Tests

**Server, without a site** (`ury/loyalty/tests`)
- A provider without vouchers: capabilities, boot data and every answer are the same as before.
- Each error code, rollback after a refusal, rights per role, branch check, rate limit.
- Split, merge, return and delete call the provider once, with `vouchers` on and off.

**Server, on a site, with a small test provider**
- The example above gives the same total in `get_payment_totals`, on the draft, on the closed bill
  and on the print, with tax included in and added to the price.
- Two database connections apply one code: one succeeds.
- Full return, partial return, cancelled return, cancelled bill, deleted draft.
- Split and merged bills, with the voucher on either bill.

**POS**
- The line is absent without the capability or the setting.
- Scan, type, every refusal, replace a discount, remove, reopen, lost answer, double tap.
- Pay waits while a request runs. English and Arabic, right to left.

**By hand**
- A keyboard scanner and a phone's QR code; two tills with one code; the provider switched off
  before each step.

### Rollout

1. Release URY with the setting off. Nothing changes for any site.
2. Release a provider version that reports `vouchers`. Still no change.
3. Turn the setting on for one restaurant. Compare vouchers used at the provider with discounts on
   closed bills for a week.
4. Turn it on for the others.

To stop, turn the setting off. The line disappears, and open bills that carry a voucher can still
be closed or cancelled.

An older provider with a newer URY works: `vouchers` is false by default. A newer provider with an
older URY works too: nothing calls the new methods.

### Task list

S: one file or method with its tests. M: a few files. L: a feature across server and screen.

| # | Task | Size | After |
|---|---|---|---|
| 1 | Contract: `Voucher`, methods with defaults, error codes, contract tests | S | |
| 2 | Settings, capability and boot data | S | 1 |
| 3 | The four API methods with rights, branch, rate limit, replace-discount step | M | 1, 2 |
| 4 | Lifecycle calls: split, merge, delete | M | 1 |
| 5 | Lifecycle calls: full and partial return | M | 1 |
| 6 | Test provider and site tests for totals, tax, two connections | M | 3, 4, 5 |
| 7 | POS client, Voucher line and side sheet, wording in all languages | L | 3 |
| 8 | POS: reopen, lost answer, discount and points on one bill | M | 7 |
| 9 | Browser test of the whole flow and an update of this document | M | 6, 8 |

Tasks 4 and 5 can run next to 3. A provider can be built against task 1 alone.

### Not included

- Issuing, selling or listing vouchers at the till
- More than one voucher per bill, or keeping the rest of a voucher
- Scanning with a tablet's camera
- Vouchers in Serve or in guest self-ordering
- Using ERPNext Coupon Codes as vouchers in the built-in provider

### Open questions

1. **Full return:** should the guest get the voucher back? Proposed: yes, with a setting.
2. **Split bill:** should the voucher stay on the original bill, or be removed as points are?
   Proposed: stay, so a voucher is not lost by accident.
3. **Walk-in customer:** is the code enough, or must the member be on the bill first? Proposed: the
   code is enough, and the member's name is shown.
4. **Free dish:** the cheapest or the dearest of several matching dishes? Proposed: the cheapest.
5. **Receipt:** is the discount line enough, or should the voucher have its own line? Proposed:
   start with the discount line.
