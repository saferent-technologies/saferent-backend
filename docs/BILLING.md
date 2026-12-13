# SafeRent billing (landlord plans)

Landlord subscriptions, the free first property, coupons, Razorpay payments, invoices and refunds.
Money is always **integer paise**. Dates are ISO 8601 (UTC); plan days end at 23:59:59.999 IST.
All responses use the v1 envelope `{ success, message, data, meta, errorCode, reason, details }`.

## Plans

Plans are sold **per property group** and cover only their property types:

| Group | Property types |
|---|---|
| `RESIDENTIAL` Homes and flats | Apartment, independent building, villa, individual house, duplex, farmhouse |
| `PG` PG and hostels | PG, hostel |
| `COMMERCIAL` | Office space, shop, showroom, warehouse, industrial, commercial complex, coworking |
| `LAND` | Residential / commercial plots, agricultural and industrial land |
| `ALL` **Complete** | Every property type, every feature |

A landlord has at most one plan per group. A property is covered by a live plan of its group whose
property types include its type, or by a live Complete plan. Anything else on a property that no plan
covers is blocked with `TYPE_NOT_COVERED` (402) while enforcement is ON. A plan can be narrowed to some
types of its group (for example an "Apartments only" plan).

| Code | Group | Limit | Starting prices (change in the portal) |
|---|---|---|---|
| `STARTER` Landlord Starter | RESIDENTIAL | 10 units | ₹199 / month, ₹1,999 / year |
| `PRO` Landlord Pro | RESIDENTIAL | Unlimited, every feature | ₹499 / month, ₹4,999 / year |
| `PG_STARTER` | PG | 30 beds | ₹299 / month, ₹2,999 / year |
| `PG_PRO` | PG | Unlimited, every feature | ₹799 / month, ₹7,999 / year |
| `COMMERCIAL_PRO` Commercial | COMMERCIAL | Unlimited, every feature | ₹999 / month, ₹9,999 / year |
| `LAND` Land and plots | LAND | Unlimited | ₹149 / month, ₹1,499 / year |
| `COMPLETE` SafeRent Complete | ALL | Unlimited, every type, every feature | ₹1,499 / month, ₹14,999 / year |

One price per period (1, 3, 6, 12 or 24 months), set in the portal (Billing → Plans and prices), where
Super Admin can also create plans. **Level** decides upgrades inside a group: higher level = upgrade
(prorated), lower = downgrade (from the next renewal). A change of price, features, limit or property
types saves a **new plan version**: current subscribers keep their version until they renew.

**Free plan (once per person, not per account).** The first property: its listing (90 days, one free
renewal) and its first tenancy (lease + rent tracking). PG: up to 10 beds for 6 months. The person is
identified by KYC PAN, else Aadhaar e-KYC, else the verified phone (HMAC, never stored in clear).

**Free slot claim.** A person's first property takes the free slot as soon as it's created (enforcement
on or off), unless a live plan already covers its type. Landlords who had properties before billing get
it once at server start (`free_slot_backfill_v1`): their oldest live property holds it; if a tenancy
there already ended the slot is `USED_UP`, a running tenancy becomes the free tenancy, and a live listing
starts its free listing days on that day. The property holding an `IN_USE` slot never appears in
`uncovered`.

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

`details.reason`: `FEATURE` | `UNIT_LIMIT` | `TYPE_NOT_COVERED` | `FREE_USED_UP` | `EXPIRED`.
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
| POST | `/plans` | billing.plans.manage (new plan: code, family (group), name, level, unitLimit, propertyTypes, features, periods `[{ months, pricePaise }]`) |
| PUT | `/plans/:code` | billing.plans.manage (new version when prices / features / limit change; `reason` required) |
| PUT | `/addons/:code` | billing.plans.manage |
| GET | `/coupons`, `/coupons/:id` | billing.coupons.manage or .approve |
| POST | `/coupons` | billing.coupons.manage (big coupons → `PENDING_APPROVAL`) |
| PUT | `/coupons/:id` | billing.coupons.manage (live coupons: title, description, end date, limits only) |
| POST | `/coupons/:id/approve` | billing.coupons.approve (not your own coupon, except Super Admin) |
| POST | `/coupons/:id/reject` | billing.coupons.approve `{ reason }` → back to DRAFT, creator notified |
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

Big coupons (over 50%, above the approval limit, or a free plan) wait for approval; Super Admins and
Finance Admins are notified. Super Admin is the final approver: their own big coupons go live at once
(recorded as approved by them) and they can approve anyone's coupon.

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

## iPhone purchases (Apple In App Purchase)

iOS sells plans as **Non Renewing Subscriptions**, one App Store product per plan period.

* Product id format: `com.saferenttechnologies.ios.<plancode>.<months>m` (for example `com.saferenttechnologies.ios.pro.12m`).
* Mapping table `plan_period_store_products` (plan code, months, platform APPLE, product id, active). Edit it in
  Portal → Billing → Plans → **App Store ids**. A period with no active id is not offered on iPhone.
* `GET /billing/plans` adds `appleProductId` to a period only when an active mapping exists.
* The price Apple charged (GST inclusive) is what the invoice and reports use. Apple's commission is stored on the
  payment as `fee_paise` (Settings → App Store → Apple fee %, 15 or 30).

### Flow

1. `POST /billing/apple/intent` `{ planCode, periodMonths, productId }` → `{ orderId, appAccountToken }`
   (landlord only, same rules as checkout, no coupons).
2. The app buys with StoreKit 2 using `appAccountToken`.
3. `POST /billing/apple/verify` `{ signedTransaction, orderId? }` → same data as `GET /billing/me`.
   The server checks the JWS chain up to Apple Root CA G3, the signature, the bundle id and the environment, finds
   the order by `appAccountToken`, and activates or extends the plan (an early renewal starts after the current end
   date). Idempotent on `transactionId`. Errors: 400 bad transaction, 404 order not found, 409 order / product
   mismatch or refunded. Never 403 / 412.
   Ask to Buy and purchases delivered on the next launch: call verify without `orderId`.
4. `POST /billing/apple/notifications` (public; set it as the **App Store Server Notifications V2** URL for both
   Production and Sandbox in App Store Connect). `REFUND` ends the bought period and sends `REFUND_DONE`;
   `CONSUMPTION_REQUEST` is only recorded; others are ignored. Deduped on `notificationUUID`.

### Setup

* Put `AppleRootCA-G3.cer` in `server/assets/apple/` (see the README there). Without it verify answers 503.
* Portal → Billing → Settings → App Store: bundle id, environments (Sandbox while testing), Apple fee %, and
  the App Store Connect API key (issuer id, key id, .p8; encrypted, never shown again).
* Test certificates in `server/test/fixtures/apple/` are for unit tests only and are never trusted by the server.

## Plan reminders (push + in app, link `/billing`)

| type | when |
|---|---|
| `PLAN_RENEW_REMINDER` | 15, 7, 1 days before the end and on the end day (Settings → reminder days) |
| `PLAN_GRACE` | when grace starts, then each of the last 3 grace days |
| `PLAN_EXPIRED` | when grace ends |
| `FREE_ENDING` | a free listing (no tenant yet) ends in 7 days and in 1 day |

FCM data: `type`, `family`, `planCode`, `daysLeft` (strings, never amounts). iOS pushes carry `aps.alert`
(title, body) and `sound: default`; data keys stay at the top level. Each reminder is sent once (deduped).

## Store billing in the apps (Dec 2026)

Plans are bought **inside the apps**: Android with Google Play Billing and user choice billing (India:
Google shows a choice screen, Google Play or Razorpay), iOS with Apple In-App Purchase only. The website
keeps Razorpay checkout for people who come there themselves; the apps never link to it.

### One catalog, a price list per channel

* Codes, features and limits are the same everywhere. Prices (before GST) per channel WEB / ANDROID / IOS:
  WEB = the plan version's periods; `plan_period_prices` (plan_code, period_months, channel, price_paise,
  save_percent, active, effective_from) sets another price or switches a period off for a channel.
  No row = the web price.
* Store ids: `plan_period_store_products` (platform GOOGLE / APPLE, product_id, base_plan_id, active).
  Play: one subscription product per plan (`starter`, `pro`, `pg_starter`, `pg_pro`, `complete`) with a
  prepaid base plan per period (`prepaid-1m`, `prepaid-12m`). Apple: one Non Renewing Subscription per period
  (`com.saferenttechnologies.ios.starter.12m`). A store channel offers a period only with an active store id.
* The store price must match: Play Console base plan price for India and the App Store price for India =
  channel price + GST. Portal: Billing > Plans > **Channels** (Web on / off, Android and iPhone price,
  Play product + base plan id, App Store product id, on / off per channel, start date). Play prices are
  read with the Android Publisher API and shown with a mismatch badge; Apple prices can't be read.
* `GET /billing/plans?platform=android|ios|web` (none = web, old apps): only that channel's plans,
  periods and prices. Android periods carry `googleProductId` and `googleBasePlanId`, iOS periods
  `appleProductId`. `sellable: false` when the kill switch is off. Add-ons: web only.
* `POST /billing/quote` takes `platform` too. iOS quotes refuse coupons (`COUPON_NOT_FOR_STORE`). Store
  upgrades: the stores sell fixed prices, so the new plan starts now at its full price and the unused value
  of the current period becomes extra days (`storeUpgrade.creditDays`).
* `POST /billing/checkout` is website only (`platform` other than web → 400 `STORE_CHANNEL`).
* App config `payments.inAppPlans = { android: true, ios: true }` (default on): kill switch only.

### Android: Google Play

Setup (Play Console): enroll in **User choice billing (India)**; create the subscription products and
prepaid base plans; link a Google Cloud service account with Android Publisher access (key: Billing >
Settings > Google Play, or `GOOGLE_PLAY_SERVICE_ACCOUNT_FILE`); Real time developer notifications to a
Pub/Sub topic with a **push** subscription to `POST /api/v1/billing/google/rtdn` with authentication
(service account email + audience = the URL, set both in Billing > Settings > Google Play).

* `POST /billing/google/intent { planCode, periodMonths }` → `{ orderId, obfuscatedAccountId, productId,
  basePlanId }`. Order channel ANDROID, gateway GOOGLE_PLAY, Android price. `obfuscatedAccountId` = HMAC
  of the user id (stored as `users.play_account_id`).
* `POST /billing/google/verify { purchaseToken, productId, orderId? }`: subscriptionsv2.get; the line item
  must be the product, the obfuscated account must be this user; pending → **202** `{ pending: true }`;
  active → order PAID, payment (GOOGLE_PLAY, Google order id, fee %), plan activated or extended like
  Razorpay, invoice, `PAYMENT_SUCCESS`; then acknowledged on the server (job retries; Google refunds
  unacknowledged purchases after 3 days). Idempotent on the purchase token (SHA-256 unique). Errors: 400
  invalid token, 404 order, 409 product / user mismatch. Never 403 / 412.
* `POST /billing/google/alternative { orderId, externalTransactionToken, couponCode? }`: the user picked
  Razorpay on the choice screen. Same Android price (coupons allowed here); returns the same data as
  `POST /billing/checkout`; then the app calls `checkout/{orderId}/verify`. A job reports each captured
  payment to Google (externaltransactions.create, within 24 hours) and each refund (refund). Google's
  service fee is the Play fee minus 4 points; recorded as the payment fee.
* RTDN: SUBSCRIPTION_PURCHASED activates a purchase the app never verified (or a pending one);
  CANCELED / EXPIRED: prepaid plans just end; VOIDED_PURCHASE: refund, the plan period ends, `REFUND_DONE`.
  Idempotent on messageId. Google Play refunds are done in Play Console, not in the portal.

### iOS: Apple

As above (Apple In-App Purchase); products and prices come from the IOS price list.

### Reports and invoices

Invoices show "Paid through" (Google Play, Apple App Store, Razorpay Android app, Razorpay website). Store
purchases: the invoice is what the user paid the store; the store fee is stored separately. Dashboard:
revenue by channel (Web, Android Play, Android Razorpay, iOS) with fee, GST and net (paid minus fee minus
GST), and the monthly Google report (Play purchases, user choice payments reported / waiting, refunds).

### Texts

App texts (402, banner, push) may say Renew / Upgrade, but never mention the website, a link or Razorpay
(`APP_FORBIDDEN` in `src/lib/billing/texts.ts`, tested). Texts outside the apps (SMS, WhatsApp, email)
carry the website renew link.

### Reminders outside the apps

Same days as the push reminders (15, 7, 1, 0 days before the end; grace start and last 3 grace days;
expired; free listing 7 and 1 days). WhatsApp template (only with the user's WhatsApp consent), else SMS
(MSG91 Flow, DLT template), plus email to a verified address. Sent 10:00 to 20:00 IST only; grace start and
expiry (around midnight) go out in the morning run. Template variables: plan name, when, link.
Setup: `.env` `SMS_PROVIDER`, `MSG91_AUTH_KEY`, `WHATSAPP_PROVIDER`, `WHATSAPP_TOKEN`,
`WHATSAPP_PHONE_NUMBER_ID`; template ids in Billing > Settings > Reminders outside the app. Logs: template
name and result only.
