import { GROUP_LABELS, type Family } from "./catalog";

/*
 * Two sets of billing texts:
 *   APP: what reaches the Android / iOS apps (402 messages, /billing/me banner, push and in app
 *        notifications). Plans are bought in the app (Play / App Store), so "Renew" / "Upgrade" are fine,
 *        but never the website, a link or Razorpay (store rules; on Android Razorpay appears only on
 *        Google's choice screen).
 *   CTA: website, SMS, WhatsApp and email (outside the apps), which may carry the website link.
 * No dashes in user visible text.
 */

/** What the app texts must never contain (checked in tests). */
export const APP_FORBIDDEN = /(website|saferenttechnologies\.com|razorpay|https?:\/\/|www\.)/i;

export const WEBSITE = "https://app.saferenttechnologies.com";

/** "Homes and flats", "PG and hostels" … and "SafeRent Complete" for the all types plans. */
export function groupLabelOf(family: string | null | undefined): string | undefined {
  if (!family) return undefined;
  if (family === "ALL") return "SafeRent Complete";
  return GROUP_LABELS[family as Family];
}

export const fmtDay = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
export const inDays = (n: number) => (n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`);
const planOf = (groupLabel?: string) => (groupLabel ? `Your ${groupLabel} plan` : "Your plan");

/** /billing/me banner (APP: may say Renew, never the website). */
export function bannerText(type: "GRACE" | "EXPIRING" | "EXPIRED", c: { groupLabel?: string; daysLeft?: number; graceEndsAt?: Date | null }): string {
  const plan = planOf(c.groupLabel);
  if (type === "EXPIRING") return `${plan} ends ${inDays(c.daysLeft ?? 0)}. Renew to keep your features.`;
  if (type === "GRACE") return `${plan} has ended. Everything works until ${c.graceEndsAt ? fmtDay(c.graceEndsAt) : "the end of the grace days"}. Renew to keep it that way.`;
  return `${plan} has expired. Renew to turn paid features back on.`;
}

/** Website renew link for a plan (used in SMS / WhatsApp / email only). */
export const renewLink = (planCode?: string | null) => `${WEBSITE}/billing/renew${planCode ? `?plan=${encodeURIComponent(planCode)}` : ""}`;
