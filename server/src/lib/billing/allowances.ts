/*
 * A plan that has ended gives nothing (pure rules).
 *   Effective status from the dates, so a request right after the end date already sees it ended even if
 *   the job hasn't run yet. Plan allowances (tenant reports included, free boosts) only count while the
 *   plan is live; add-ons bought separately (and coupon / staff grants) stay.
 */

export type SubStatus = "ACTIVE" | "GRACE" | "EXPIRED" | "CANCELLED";

export interface SubDates {
  status: string;
  endsAt?: Date | null;
  graceEndsAt?: Date | null;
  cancelAtPeriodEnd?: boolean;
}

/** Status as of `now`: ACTIVE past its end → GRACE (or EXPIRED when cancelled / no grace); GRACE past grace → EXPIRED. */
export function effectiveStatus(s: SubDates, now = new Date()): SubStatus {
  const st = s.status as SubStatus;
  if (st === "ACTIVE" && s.endsAt && s.endsAt < now) {
    if (s.cancelAtPeriodEnd) return "EXPIRED";
    return s.graceEndsAt && s.graceEndsAt > now ? "GRACE" : "EXPIRED";
  }
  if (st === "GRACE" && s.graceEndsAt && s.graceEndsAt <= now) return "EXPIRED";
  return st;
}

export const liveStatus = (st: string) => st === "ACTIVE" || st === "GRACE";

export interface BalanceRow {
  id: string;
  addonCode: string;
  quantity: number;
  /** PLAN | PURCHASE | COUPON | STAFF */
  source: string;
  sourceRef: string | null;
  expiresAt: Date | null;
}

/** PLAN = included in a plan (only while that plan is live); ADDON = bought or granted, stays. */
export const balanceKind = (b: Pick<BalanceRow, "source">): "PLAN" | "ADDON" => (b.source === "PLAN" ? "PLAN" : "ADDON");

const usable = (b: BalanceRow, liveSubIds: Set<string>, now: Date) => b.quantity > 0 && (!b.expiresAt || b.expiresAt > now) && (balanceKind(b) === "ADDON" || (!!b.sourceRef && liveSubIds.has(b.sourceRef)));

/** /billing/me balances: per add-on code, ADDON and PLAN separately (PLAN 0 once the plan has ended). */
export function splitBalances(rows: BalanceRow[], liveSubIds: Set<string>, now = new Date()): Array<{ addonCode: string; quantity: number; source: "ADDON" | "PLAN" }> {
  const out = new Map<string, { addonCode: string; quantity: number; source: "ADDON" | "PLAN" }>();
  for (const b of rows) {
    const source = balanceKind(b);
    const key = `${b.addonCode}:${source}`;
    const row = out.get(key) ?? { addonCode: b.addonCode, quantity: 0, source };
    if (usable(b, liveSubIds, now)) row.quantity += b.quantity;
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => a.addonCode.localeCompare(b.addonCode) || (a.source === "ADDON" ? -1 : 1));
}

/** Which balance pays for one use: plan allowance first (soonest to expire), then add-ons. null = none. */
export function pickBalance(rows: BalanceRow[], addonCode: string, liveSubIds: Set<string>, now = new Date()): BalanceRow | null {
  const ok = rows.filter((b) => b.addonCode === addonCode && usable(b, liveSubIds, now));
  const byExpiry = (a: BalanceRow, b: BalanceRow) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity);
  return ok.filter((b) => balanceKind(b) === "PLAN").sort(byExpiry)[0] ?? ok.filter((b) => balanceKind(b) === "ADDON").sort(byExpiry)[0] ?? null;
}
