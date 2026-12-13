import { fmtDay, inDays, renewLink } from "./texts";
import { daysBetween, istDate } from "./dates";

/*
 * Plan and free listing reminders (pure): which push is due today, its text and its FCM data payload.
 * Types (FCM data.type): PLAN_RENEW_REMINDER, PLAN_GRACE, PLAN_EXPIRED, FREE_ENDING. Data carries
 * family and planCode, never amounts. Text has no dashes.
 */

export type ReminderType = "PLAN_RENEW_REMINDER" | "PLAN_GRACE" | "PLAN_EXPIRED" | "FREE_ENDING";

export const RENEW_DAYS = [15, 7, 1, 0];
export const GRACE_LAST_DAYS = 3;
export const FREE_ENDING_DAYS = [7, 1];

export interface Due {
  daysLeft: number;
  /** Dedupe key: one push per (period end, days left). */
  key: string;
}

/** Active plan, 15 / 7 / 1 days before the end and on the end day (not when cancelled at period end). */
export function renewReminderDue(sub: { status: string; endsAt: Date; cancelAtPeriodEnd: boolean }, now: Date, days = RENEW_DAYS): Due | null {
  if (sub.status !== "ACTIVE" || sub.cancelAtPeriodEnd) return null;
  const left = daysBetween(istDate(now), istDate(sub.endsAt));
  return days.includes(left) ? { daysLeft: left, key: `renew:${istDate(sub.endsAt)}:${left}` } : null;
}

/** In grace: one push on each of the last 3 grace days (the push when grace starts is sent by the move to GRACE). */
export function graceReminderDue(sub: { status: string; graceEndsAt: Date }, now: Date, lastDays = GRACE_LAST_DAYS): Due | null {
  if (sub.status !== "GRACE") return null;
  const left = daysBetween(istDate(now), istDate(sub.graceEndsAt));
  return left >= 0 && left < lastDays ? { daysLeft: left, key: `grace:${istDate(sub.graceEndsAt)}:${left}` } : null;
}

/** Free listing (no tenant yet) ending in 7 days and in 1 day. */
export function freeEndingDue(slot: { status: string; kind: string | null; listingEndsAt: Date | null; firstLeaseId: string | null }, now: Date, sent: string[] = [], days = FREE_ENDING_DAYS): Due | null {
  if (slot.status !== "IN_USE" || slot.kind !== "UNIT" || !slot.listingEndsAt || slot.firstLeaseId) return null;
  const left = daysBetween(istDate(now), istDate(slot.listingEndsAt));
  const key = `${istDate(slot.listingEndsAt)}:${left}`;
  return days.includes(left) && !sent.includes(key) ? { daysLeft: left, key } : null;
}

/** Push / in app text (APP: may say Renew, never the website or Razorpay; see texts.ts). */
export function reminderText(type: ReminderType, c: { groupLabel?: string; daysLeft?: number; graceEndsAt?: Date | null; graceStart?: boolean }): { title: string; body: string } {
  const plan = c.groupLabel ? `Your ${c.groupLabel} plan` : "Your plan";
  const until = c.graceEndsAt ? fmtDay(c.graceEndsAt) : "the end of the grace days";
  switch (type) {
    case "PLAN_RENEW_REMINDER":
      return { title: `${plan} ends ${inDays(c.daysLeft ?? 0)}`, body: c.daysLeft === 0 ? "Today is the last day. Renew to keep your features and listings." : "Renew to keep your features and listings without a break." };
    case "PLAN_GRACE":
      return c.graceStart
        ? { title: `${plan} has ended`, body: `Everything works until ${until}. Renew to keep it that way.` }
        : { title: `${plan} stops ${inDays(c.daysLeft ?? 0)}`, body: `Everything works until ${until}. Renew to keep your listings live.` };
    case "PLAN_EXPIRED":
      return { title: `${plan} has expired`, body: "Renew to show your listings again." };
    case "FREE_ENDING":
      return { title: `Your free listing ends ${inDays(c.daysLeft ?? 0)}`, body: "Renew it once for free, or choose a plan to keep it live." };
  }
}

/** SMS / WhatsApp / email text (CTA allowed: outside the apps), with the website renew link. */
export function reminderCtaText(type: ReminderType, c: { groupLabel?: string; daysLeft?: number; graceEndsAt?: Date | null; planCode?: string | null }): { subject: string; text: string; link: string } {
  const plan = c.groupLabel ? `Your SafeRent ${c.groupLabel} plan` : "Your SafeRent plan";
  const link = renewLink(c.planCode);
  const until = c.graceEndsAt ? fmtDay(c.graceEndsAt) : null;
  switch (type) {
    case "PLAN_RENEW_REMINDER":
      return { subject: `${plan} ends ${inDays(c.daysLeft ?? 0)}`, text: `${plan} ends ${inDays(c.daysLeft ?? 0)}. Renew on our website to keep your features and listings without a break: ${link}`, link };
    case "PLAN_GRACE":
      return { subject: `${plan} has ended`, text: `${plan} has ended.${until ? ` Everything works until ${until}.` : ""} Renew on our website to keep it that way: ${link}`, link };
    case "PLAN_EXPIRED":
      return { subject: `${plan} has expired`, text: `${plan} has expired and your listings are hidden. Renew on our website to show them again: ${link}`, link };
    case "FREE_ENDING":
      return { subject: `Your free SafeRent listing ends ${inDays(c.daysLeft ?? 0)}`, text: `Your free SafeRent listing ends ${inDays(c.daysLeft ?? 0)}. Renew it once for free or choose a plan on our website: ${link}`, link };
  }
}

/** FCM data payload (strings only; no amounts). */
export function reminderData(type: ReminderType, c: { family?: string | null; planCode?: string | null; daysLeft?: number | null }): Record<string, string> {
  return {
    type,
    ...(c.family ? { family: c.family } : {}),
    ...(c.planCode ? { planCode: c.planCode } : {}),
    ...(c.daysLeft != null ? { daysLeft: String(c.daysLeft) } : {}),
  };
}
