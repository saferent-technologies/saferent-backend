# Account deletion (Apple and Google requirement)

## In the apps and on the website

* `GET /api/v1/me/deletion-check` → `{ canDelete, blocker: { code, message } | null }` (for the confirm screen).
* `DELETE /api/v1/me` → `200 { deleted: true }`; the app then signs out.
  `409 ACCOUNT_DELETION_BLOCKED` with `details.code`:
  `ACTIVE_LEASE` ("You have an active lease. End it before deleting your account."), `PENDING_PAYMENT`,
  `PENDING_RENT_REQUEST`, `PENDING_REFUND`, `STAFF_ACCOUNT`.
* Website: Settings > Delete my account (customers).

What happens (`services/accountDeletion.ts`):

* Erased: name, phone, email, photo, birth date, city / state, area, SafeRent ID, landlord business /
  address / PAN / GSTIN / selfie / emergency contacts, tenant and agent details, KYC personal fields and
  files, ID document vault (crypto shredded), FCM tokens, sessions, notifications, home alerts, pending
  invitations. The Firebase Auth user is deleted (Admin SDK).
* Listings are archived (hidden). Plans stop at their end date, nothing renews.
* Kept for the law, without other personal fields: payments, invoices (as issued), GST records, consent
  records, signed leases (by id).
* Audit: `account.erased` with internal ids only.

## Public page and requests

* `https://saferenttechnologies.com/delete-account` (put this URL in Google Play > Data safety and in App
  Store Connect): steps plus a request form for people who can't sign in.
* `POST /api/v1/public/account-deletion-requests { phone, email?, name?, reason? }` (rate limited, honeypot).
* Portal: Users > Deletion requests (`users.delete`): New / In progress / Done / Rejected. Call the number to
  confirm the person, then "Delete account" (runs the same erase) or "Reject". Closed requests keep only the
  last 4 digits of the phone.
