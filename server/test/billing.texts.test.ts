import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { reminderCtaText, reminderText, type ReminderType } from "../src/lib/billing/reminders";
import { APP_FORBIDDEN, bannerText, groupLabelOf, renewLink } from "../src/lib/billing/texts";

// Plans are bought in the apps (Play / App Store): app texts may say Renew / Upgrade, never the website,
// a link or Razorpay.
const TYPES: ReminderType[] = ["PLAN_RENEW_REMINDER", "PLAN_GRACE", "PLAN_EXPIRED", "FREE_ENDING"];
const src = (f: string) => readFileSync(path.resolve(process.cwd(), f), "utf8");
/** Every `message: "..."` / `message: \`...\`` literal in a file (402 PLAN_REQUIRED messages). */
const messages = (f: string) => [...src(f).matchAll(/message: (?:"([^"]+)"|`([^`]+)`)/g)].map((m) => m[1] ?? m[2]!);

describe("app texts never mention the website or Razorpay", () => {
  it("402 PLAN_REQUIRED messages", () => {
    const all = [...messages("src/lib/billing/entitlements.ts"), ...messages("src/lib/billing/policy.ts"), ...messages("src/services/billing/enforce.ts")];
    expect(all.length > 8).toBe(true);
    for (const m of all) expect(APP_FORBIDDEN.test(m)).toBe(false);
    for (const m of all) expect(/[–—]| - /.test(m)).toBe(false);
    expect(all).toContain("This feature isn't included in your current plan. Upgrade to use it.");
  });
  it("/billing/me banner", () => {
    expect(bannerText("EXPIRING", { groupLabel: "Homes and flats", daysLeft: 7 })).toBe("Your Homes and flats plan ends in 7 days. Renew to keep your features.");
    for (const t of ["EXPIRING", "GRACE", "EXPIRED"] as const) expect(APP_FORBIDDEN.test(bannerText(t, { groupLabel: groupLabelOf("PG"), daysLeft: 1, graceEndsAt: new Date() }))).toBe(false);
  });
  it("push and in app reminder texts", () => {
    expect(reminderText("PLAN_RENEW_REMINDER", { daysLeft: 7 }).title).toBe("Your plan ends in 7 days");
    expect(reminderText("PLAN_EXPIRED", {}).title).toBe("Your plan has expired");
    for (const t of TYPES) {
      const x = reminderText(t, { groupLabel: "SafeRent Complete", daysLeft: 1, graceEndsAt: new Date(), graceStart: true });
      expect(APP_FORBIDDEN.test(`${x.title} ${x.body}`)).toBe(false);
    }
  });
});

describe("texts outside the apps (SMS, WhatsApp, email)", () => {
  it("carry the website renew link with the plan code", () => {
    expect(renewLink("STARTER")).toBe("https://app.saferenttechnologies.com/billing/renew?plan=STARTER");
    for (const t of TYPES) {
      const x = reminderCtaText(t, { groupLabel: "PG and hostels", planCode: "PG_PRO", daysLeft: 7 });
      expect(x.text).toContain(x.link);
      expect(/[–—]/.test(x.subject)).toBe(false);
    }
  });
  it("Complete is named SafeRent Complete", () => {
    expect(groupLabelOf("ALL")).toBe("SafeRent Complete");
  });
});
