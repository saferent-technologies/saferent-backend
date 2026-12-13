import { reminderCtaText, type ReminderType } from "../../lib/billing/reminders";
import { inSendWindow, sendSmsTemplate, sendWhatsAppTemplate, type SendResult } from "../../lib/messaging";
import { fmtDay, inDays } from "../../lib/billing/texts";
import { prisma } from "../../lib/prisma";
import { sendEmail } from "../email";
import { planReminderEmail } from "../templates";
import { billingSettings } from "./settings";

/*
 * Reminders outside the apps (SMS, WhatsApp, email) with the website renew link. Allowed: store rules
 * only cover what's inside the apps. Sent between 10:00 and 20:00 IST, WhatsApp only with the user's
 * WhatsApp consent, email only to a verified address. Logs template name and result only.
 */
export async function sendOutsideReminder(
  userId: string,
  type: ReminderType,
  info: { planCode?: string | null; groupLabel?: string | null },
  extra: { daysLeft?: number; graceEndsAt?: Date | null } = {},
  now = new Date(),
): Promise<Record<"sms" | "whatsapp" | "email", SendResult>> {
  const out: Record<"sms" | "whatsapp" | "email", SendResult> = { sms: "SKIPPED", whatsapp: "SKIPPED", email: "SKIPPED" };
  if (!inSendWindow(now)) return out;
  const [s, user] = await Promise.all([
    billingSettings(),
    prisma.user.findUnique({ where: { id: userId }, select: { firebaseUid: true, fullName: true, phoneNumber: true, email: true, emailVerified: true, accountStatus: true } }),
  ]);
  if (!user || user.accountStatus !== "ACTIVE") return out;
  const wa = await prisma.userConsent.findFirst({ where: { userUid: user.firebaseUid, consentType: "WHATSAPP" }, orderBy: { acceptedAt: "desc" }, select: { granted: true } });
  const cta = reminderCtaText(type, { groupLabel: info.groupLabel ?? undefined, planCode: info.planCode, daysLeft: extra.daysLeft, graceEndsAt: extra.graceEndsAt });
  const plan = info.groupLabel ?? "SafeRent";
  const when = type === "PLAN_GRACE" && extra.graceEndsAt ? fmtDay(extra.graceEndsAt) : inDays(extra.daysLeft ?? 0);
  const vars = [plan, when, cta.link];
  const ch = s.reminder_channels ?? { sms: true, whatsapp: true, email: true };
  if (ch.whatsapp && wa?.granted) out.whatsapp = await sendWhatsAppTemplate(user.phoneNumber, s.whatsapp_templates?.[type], vars);
  // SMS when WhatsApp didn't go (or isn't allowed): one phone message per reminder.
  if (ch.sms && out.whatsapp !== "SENT") out.sms = await sendSmsTemplate(user.phoneNumber, s.sms_templates?.[type], vars);
  if (ch.email && user.email && user.emailVerified) {
    out.email = await sendEmail(user.email, planReminderEmail({ subject: cta.subject, text: cta.text, link: cta.link, name: user.fullName }))
      .then((): SendResult => "SENT")
      .catch((): SendResult => "FAILED");
  }
  console.info("[billing] reminder outside app", { template: type, ...out });
  return out;
}
