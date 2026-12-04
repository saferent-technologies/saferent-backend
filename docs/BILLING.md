# SafeRent billing (landlord plans)

Landlord subscriptions, the free first property, coupons, Razorpay payments, invoices and refunds.
Money is always **integer paise**. Dates are ISO 8601 (UTC); plan days end at 23:59:59.999 IST.
All responses use the v1 envelope `{ success, message, data, meta, errorCode, reason, details }`.

## Plans

One price per period (no per seat pricing). Super Admin sets every price, feature and limit in the
portal (Billing → Plans and prices) and can create new plans.

| Code | For | Limit | Starting prices (change in the portal) |
|---|---|---|---|
| `STARTER` | Landlords (RESIDENTIAL) | 10 units | ₹199 / month, ₹1,999 / year |
| `PRO` | Landlords (RESIDENTIAL) | Unlimited, every feature | ₹499 / month, ₹4,999 / year |
| `PG_STARTER` | PG / hostel | 30 beds | ₹299 / month, ₹2,999 / year |
| `PG_PRO` | PG / hostel | Unlimited, every feature | ₹799 / month, ₹7,999 / year |

A plan can be sold for 1, 3, 6, 12 or 24 months, each with its own price. **Level** (sort order) decides
upgrades: a higher level in the same family is an upgrade (prorated), a lower one a downgrade (from the
next renewal). A change of price, features or limit saves a **new plan version**: current subscribers
keep their version until they renew. Plans in the old per seat format are moved to the new format once
at server start.

**Free plan (once per person, not per account).** The first property: its listing (90 days, one free
renewal) and its first tenancy (lease + rent tracking). PG: up to 10 beds for 6 months. The person is
identified by KYC PAN, else Aadhaar e-KYC, else the verified phone (HMAC, never stored in clear).

**Plan states.** `ACTIVE` → `GRACE` (7 days, features still on, renew banner) → `EXPIRED`.
`CANCELLED` = ended early (staff or full refund). Data is never deleted when a plan ends.

## Enforcement (402)

Switch: portal → Billing → Settings → Plan limits. **Default OFF.** While OFF nothing is blocked.

When ON, a landlord action not covered by their plan returns:

```json
HTTP 402
{ "success": false, "message": "Upgrade your plan to use this feature.", "errorCode": "PLAN_REQUIRED",
  "reason": "PLAN_REQUIRED", "details": { "feature": "inspections", "suggestedPlan": "PRO", "reason": "FEATURE" }, "data": null }
```

`details.reason`: `FEATURE` | `UNIT_LIMIT` | `FREE_USED_UP` | `EXPIRED`.
Staff are never blocked. Managers / agents are checked against the property owner's plan.

| Feature | Checked on |
|---|---|
| `listing` | submit, change request submit, publish |
| units / beds | add flat, add flats in bulk, add bed (plan unit limit / free plan limit) |
| new tenancy | invite tenant, approve application, assign bed (free property's first tenancy, or any plan with leases) |
| new property | create property (plan or free slot) |
| `qr_codes` | property QR links and image |
| `society` | society details, parking slots, lease society approval |
| `compliance` | property and lease compliance |
| `safety` | property safety |
| `furniture_register` | furniture register writes |
| `inspections` | create / update inspection |
| `announcements` | create announcement |
| `auto_rent_reminders` | rent reminder settings |

Not blocked on purpose: ownership documents and declaration (needed to list), maintenance requests,
rent receipts, the move-in / move-out comparison (tenants use them).

While ON, published listings without a plan or free listing days are hidden from search and the public
site (`properties.billing_hidden`), and come back after payment.

## App APIs (landlord)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/billing/me` | Plans per family, free property, features, credits, banner |
| GET | `/api/v1/billing/plans` | Plans, add-ons, free plan details |
| POST | `/api/v1/billing/quote` | Price breakup (bad coupon → `couponError`, price still returned) |
| POST | `/api/v1/billing/checkout` | Header `Idempotency-Key`. Total 0 → `status: PAID` at once |
| POST | `/api/v1/billing/checkout/:orderId/verify` | Razorpay success callback |
| GET | `/api/v1/billing/orders/:orderId` | Poll after `PAYMENT_PENDING` |
| GET | `/api/v1/billing/history` | Paid / failed orders with invoice |
| GET | `/api/v1/billing/invoices/:id/pdf` | Own invoice PDF |
| POST | `/api/v1/billing/redeem` | `{ code }` free plan / free add-on / extra days |
| GET | `/api/v1/billing/referral` | My code and counts |
| POST | `/api/v1/billing/referral/apply` | `{ code }` before the first payment, new accounts only |
| POST | `/api/v1/billing/subscriptions/:family/cancel` | Ends on the end date, no refund |
| POST | `/api/v1/billing/subscriptions/:family/resume` | Undo cancel |
| PUT | `/api/v1/billing/subscriptions/:family/scheduled-change` | `{ planCode \| null }` smaller plan from next renewal |
| PUT | `/api/v1/billing/subscriptions/:family/auto-renew` | Not available yet (answers 412 `FEATURE_DISABLED`) |
| POST | `/api/v1/billing/free-listing/renew` | The one free renewal |
| PUT | `/api/v1/billing/gstin` | `{ gstin \| null }` printed on invoices |

Quote / checkout bodies:

```json
{ "kind": "PLAN", "planCode": "PRO", "periodMonths": 12, "couponCode": "WELCOME10" }
{ "kind": "ADDON", "addonCode": "TENANT_REPORT", "quantity": 3 }
```

`purpose` is decided by the server: `NEW`, `RENEW` (early renewal starts after the current end),
`UPGRADE` (higher level, prorated, keeps the end date), `ADDON`. A trial or complimentary plan is
simply replaced by a paid one. A smaller plan can't be bought
while the current one is live (`QUOTE_INVALID` / `DOWNGRADE_AT_RENEWAL`).

Checkout response: `{ orderId, status, gatewayOrderId, keyId, amount, currency, expiresAt, prefill, order }`.
Open Razorpay Checkout with `keyId` + `gatewayOrderId`, then call verify with
`{ razorpayPaymentId, razorpayOrderId, razorpaySignature }`. Unpaid orders expire after 30 minutes.

Errors (`errorCode`): `QUOTE_INVALID`, `COUPON_INVALID` (`details.code` = coupon reason),
`PAYMENTS_NOT_CONFIGURED` (503), `PAYMENT_NOT_VERIFIED`, `PAYMENT_PENDING` (412), `PAYMENT_FAILED` (422),
`PLAN_REQUIRED` (402).

Notifications (`data.type`): `PAYMENT_SUCCESS`, `PAYMENT_FAILED`, `PLAN_RENEWAL_REMINDER` (`daysLeft`),
`PLAN_GRACE`, `PLAN_EXPIRED`, `PLAN_EXTENDED`, `PLAN_TRIAL`, `FREE_SLOT_USED_UP`, `FREE_SLOT_RESET`,
`REFUND_PROCESSED`, `OFFER_FOR_YOU`.

## Portal APIs (staff): `/api/v1/admin/billing`

| Method | Path | Permission |
|---|---|---|
| GET | `/dashboard` | billing.view |
| GET | `/plans` | billing.view |
| POST | `/plans` | billing.plans.manage (new plan: code, family, name, level, unitLimit, features, periods `[{ months, pricePaise }]`) |
| PUT | `/plans/:code` | billing.plans.manage (new version when prices / features / limit change; `reason` required) |
| PUT | `/addons/:code` | billing.plans.manage |
| GET | `/coupons`, `/coupons/:id` | billing.coupons.manage or .approve |
| POST | `/coupons` | billing.coupons.manage (big coupons → `PENDING_APPROVAL`) |
| PUT | `/coupons/:id` | billing.coupons.manage (live coupons: title, description, end date, limits only) |
| POST | `/coupons/:id/approve` | billing.coupons.approve (never your own coupon) |
| POST | `/coupons/:id/status` | billing.coupons.manage `{ status: ACTIVE \| PAUSED \| ARCHIVED }` |
| POST | `/coupons/:id/assign` | billing.coupons.manage `{ phones: ["+91…"] }` |
| GET | `/subscriptions` | billing.view |
| GET | `/landlords?q=` | billing.view (any landlord, for trials) |
| GET | `/customers/:userId` | billing.view |
| POST | `/customers/:userId/extend` | billing.subscriptions.extend (up to the support limit) or .manage |
| POST | `/customers/:userId/trial` | billing.trials.grant (up to the sales limit, once) or .manage (complimentary) |
| POST | `/customers/:userId/cancel` | billing.subscriptions.manage |
| POST | `/customers/:userId/free-slot/reset` | billing.free_slots.reset |
| GET | `/payments` | billing.view |
| GET / POST | `/payments/:paymentId/refund` | billing.refunds.manage |
| GET | `/invoices`, `/invoices/:id/pdf`, `/invoices/gst.csv?from=&to=` | billing.invoices.manage |
| GET | `/webhooks` | billing.audit.view or billing.settings.manage |
| POST | `/reconcile` | billing.settings.manage |
| GET | `/settings` | billing.view |
| PUT | `/settings` | billing.settings.manage (includes `enforce`) |
| PUT / DELETE | `/settings/razorpay` | billing.settings.manage (secrets encrypted, never returned) |
| GET | `/audit` | billing.audit.view |

Every staff write needs a reason and is saved in `billing_audit_log` (staff id, before, after).

Default roles: SUPER_ADMIN everything; ADMIN view; FINANCE_ADMIN view, approve coupons, refunds,
invoices, audit; SUPPORT view, extend, free slot reset, invoices; SALES view, coupons, trials.

## Razorpay

Keys: portal (Billing → Settings, encrypted) or `server/.env` (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`,
`RAZORPAY_WEBHOOK_SECRET`). Portal keys win.

Webhook URL `https://<api>/api/v1/webhooks/razorpay` (shared with wallet top ups). Events:
`payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`.
Each event id is processed once; a processing error answers 500 so Razorpay retries.
Reconciliation runs hourly (and on demand) for missed webhooks, late payments and pending refunds.

## Invoices

Number `SR/2026-27/000123` (prefix / financial year April to March IST / sequence, no gaps). Same state
as the company's GST registration → CGST + SGST, else IGST. SAC 998314. PDF stored under
`uploads/billing-invoices/`. GST report CSV per date range.

## Refunds

Full refund suggested inside the refund window (7 days) when no paid feature was used; otherwise partial
only, with a reason. A full refund ends the plan period it bought (an early renewal's refund keeps the
period already paid).

## Jobs (every 10 minutes, idempotent)

Order expiry, ACTIVE → GRACE → EXPIRED, renewal reminders at 10:00 IST (15, 7, 1, 0 days), coupon
expiry, free property checks, monthly free boosts, hourly reconciliation, listing visibility.

## Logging rules

Logs carry internal ids, event names and outcomes only. Never phones, emails, names, amounts, payment /
order / refund ids, coupon codes, invoice numbers or keys.
