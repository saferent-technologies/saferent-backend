/* Pure rules for messages outside the apps (no env, no I/O). */

/** +91XXXXXXXXXX / 91XXXXXXXXXX / XXXXXXXXXX → 91XXXXXXXXXX (Indian mobiles only). */
export function msisdn(phone: string | null | undefined): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d.length === 10 ? d : null;
  return ten && /^[6-9]\d{9}$/.test(ten) ? `91${ten}` : null;
}

/** Quiet hours: messages outside the apps go out only between 10:00 and 20:00 IST. */
export function inSendWindow(now: Date, from = 10, to = 20): boolean {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(now));
  return h >= from && h < to;
}
