import { describe, expect, it } from "vitest";
import { freeEndingDue, graceReminderDue, reminderData, reminderText, renewReminderDue } from "../src/lib/billing/reminders";

// 10:30 IST on 6 Dec 2026.
const now = new Date("2026-12-06T05:00:00Z");
const endOn = (ymd: string) => new Date(`${ymd}T18:29:59.999Z`); // 23:59:59 IST that day

describe("plan renew reminders", () => {
  it("fires 15, 7, 1 days before and on the end day only", () => {
    const days = (ymd: string) => renewReminderDue({ status: "ACTIVE", cancelAtPeriodEnd: false, endsAt: endOn(ymd) }, now)?.daysLeft ?? null;
    expect(days("2026-12-21")).toBe(15);
    expect(days("2026-12-13")).toBe(7);
    expect(days("2026-12-07")).toBe(1);
    expect(days("2026-12-06")).toBe(0);
    expect(days("2026-12-10")).toBeNull();
  });
  it("skips plans cancelled at period end and gives a stable key", () => {
    expect(renewReminderDue({ status: "ACTIVE", cancelAtPeriodEnd: true, endsAt: endOn("2026-12-13") }, now)).toBeNull();
    const a = renewReminderDue({ status: "ACTIVE", cancelAtPeriodEnd: false, endsAt: endOn("2026-12-13") }, now);
    const b = renewReminderDue({ status: "ACTIVE", cancelAtPeriodEnd: false, endsAt: endOn("2026-12-13") }, new Date("2026-12-06T15:00:00Z"));
    expect(a?.key).toBe(b?.key);
  });
  it("grace: the last 3 days only", () => {
    const g = (ymd: string) => graceReminderDue({ status: "GRACE", graceEndsAt: endOn(ymd) }, now)?.daysLeft ?? null;
    expect(g("2026-12-08")).toBe(2);
    expect(g("2026-12-06")).toBe(0);
    expect(g("2026-12-09")).toBeNull();
  });
  it("free listing ending in 7 and 1 days, once each", () => {
    const slot = { status: "IN_USE", kind: "UNIT", listingEndsAt: endOn("2026-12-13"), firstLeaseId: null };
    const due = freeEndingDue(slot, now);
    expect(due?.daysLeft).toBe(7);
    expect(freeEndingDue(slot, now, [due!.key])).toBeNull();
    expect(freeEndingDue({ ...slot, firstLeaseId: "l1" }, now)).toBeNull();
  });
});

describe("reminder payload", () => {
  it("has type, family, planCode, daysLeft and no amounts", () => {
    const d = reminderData("PLAN_RENEW_REMINDER", { family: "RESIDENTIAL", planCode: "PRO", daysLeft: 7 });
    expect(d).toEqual({ type: "PLAN_RENEW_REMINDER", family: "RESIDENTIAL", planCode: "PRO", daysLeft: "7" });
    expect(Object.values(d).every((v) => typeof v === "string")).toBe(true);
  });
  it("texts match the agreed wording and have no dashes", () => {
    expect(reminderText("PLAN_RENEW_REMINDER", { groupLabel: "Homes and flats", daysLeft: 7 }).title).toBe("Your Homes and flats plan ends in 7 days");
    const g = reminderText("PLAN_GRACE", { graceStart: true, graceEndsAt: new Date("2026-12-13T10:00:00Z") });
    expect(g.title).toBe("Your plan has ended");
    expect(g.body).toContain("Everything works until 13 Dec 2026");
    expect(reminderText("PLAN_EXPIRED", {}).body).toBe("Renew to show your listings again.");
    for (const t of ["PLAN_RENEW_REMINDER", "PLAN_GRACE", "PLAN_EXPIRED", "FREE_ENDING"] as const) {
      const x = reminderText(t, { groupLabel: "PG and hostels", daysLeft: 1, graceEndsAt: now });
      expect(/[-–—]/.test(x.title + x.body)).toBe(false);
    }
  });
});
