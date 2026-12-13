/*
 * Plan dates. Stored in UTC; cut off in IST (UTC+5:30, no daylight saving): a plan ends at
 * 23:59:59.999 IST on its last day. Pure functions.
 */

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** India calendar date (YYYY-MM-DD) of an instant. */
export function istDate(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
}

export function startOfIstDay(ymd: string): Date {
  return new Date(Date.parse(`${ymd}T00:00:00.000Z`) - IST_MS);
}

export function endOfIstDay(ymd: string): Date {
  return new Date(Date.parse(`${ymd}T23:59:59.999Z`) - IST_MS);
}

export function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Calendar months, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Whole calendar days from a to b (YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** End of a period that starts at `start` and lasts `months`: the day before the same date N months later, 23:59:59 IST. */
export function periodEnd(start: Date, months: number): Date {
  return endOfIstDay(addDays(addMonths(istDate(start), months), -1));
}

/** Early renewal / next period: starts right after the current end (00:00 IST the next day). */
export function nextPeriodStart(currentEnd: Date): Date {
  return new Date(currentEnd.getTime() + 1);
}

export function graceEnd(end: Date, graceDays: number): Date {
  return endOfIstDay(addDays(istDate(end), graceDays));
}

/** Days left in a period, counting today (IST); 0 after the end. */
export function remainingDays(now: Date, end: Date): number {
  if (now.getTime() > end.getTime()) return 0;
  return daysBetween(istDate(now), istDate(end)) + 1;
}

/** Length of a period in days (both ends included). */
export function periodDays(start: Date, end: Date): number {
  return daysBetween(istDate(start), istDate(end)) + 1;
}

/** Adds whole days to an end date, keeping the 23:59:59 IST cut off. */
export function extendEnd(end: Date, days: number): Date {
  return endOfIstDay(addDays(istDate(end), days));
}

/**
 * Dates of a bought period. An early renewal of a live (ACTIVE, not yet ended) plan starts right after
 * its current end, so no paid day is lost; anything else (new, upgrade to new, grace, expired) starts now.
 */
export function purchasePeriod(sub: { status: string; endsAt: Date } | null | undefined, purpose: string, months: number, extraDays: number, now: Date): { startsAt: Date; endsAt: Date; early: boolean } {
  const early = purpose === "RENEW" && !!sub && sub.status === "ACTIVE" && sub.endsAt > now;
  const startsAt = early ? nextPeriodStart(sub!.endsAt) : now;
  const end = periodEnd(startsAt, months);
  return { startsAt, endsAt: extraDays ? extendEnd(end, extraDays) : end, early };
}
