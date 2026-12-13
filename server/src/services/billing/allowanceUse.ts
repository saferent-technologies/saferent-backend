import { effectiveStatus, liveStatus, pickBalance } from "../../lib/billing/allowances";
import { prisma } from "../../lib/prisma";
import { planRequiredError } from "./enforce";
import { billingSettings } from "./settings";

/*
 * Tenant reports: one report uses one TENANT_REPORT: first from a live plan's allowance, then from reports
 * bought separately. Seeing the same tenant again within 30 days is free. Nothing left → 402 PLAN_REQUIRED.
 * Plan limits OFF (Billing settings) → free. Logs ids and outcomes only.
 */

const REPEAT_FREE_DAYS = 30;

export async function useTenantReport(userId: string, targetUserId: string, now = new Date()): Promise<{ charged: boolean; source: "PLAN" | "ADDON" | null }> {
  if (!(await billingSettings()).enforce) return { charged: false, source: null };
  const seen = await prisma.adminActivityLog.findFirst({
    where: { actorId: userId, action: "tenant.report", targetType: "user", targetId: targetUserId, createdAt: { gte: new Date(now.getTime() - REPEAT_FREE_DAYS * 86_400_000) } },
    select: { id: true },
  });
  if (seen) return { charged: false, source: null };
  const subs = await prisma.billingSubscription.findMany({ where: { userId }, select: { id: true, status: true, endsAt: true, graceEndsAt: true, cancelAtPeriodEnd: true, planVersionId: true } });
  const live = new Set(subs.filter((s) => liveStatus(effectiveStatus(s, now))).map((s) => s.id));
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await prisma.billingAddonBalance.findMany({ where: { userId, addonCode: "TENANT_REPORT", quantity: { gt: 0 } } });
    const pick = pickBalance(rows, "TENANT_REPORT", live, now);
    if (!pick) break;
    // Optimistic: only takes one if it is still there (two reports at the same moment can't share one).
    const r = await prisma.billingAddonBalance.updateMany({ where: { id: pick.id, quantity: { gt: 0 } }, data: { quantity: { decrement: 1 } } });
    if (r.count) return { charged: true, source: pick.source === "PLAN" ? "PLAN" : "ADDON" };
  }
  const ended = subs.find((s) => !liveStatus(effectiveStatus(s, now)));
  const endedCode = ended ? (await prisma.billingPlanVersion.findUnique({ where: { id: ended.planVersionId }, select: { plan: { select: { code: true } } } }))?.plan.code : null;
  throw planRequiredError({ reason: ended && !live.size ? "EXPIRED" : "FEATURE", feature: "tenant_reports", suggestedPlan: endedCode ?? "STARTER", message: "This feature isn't included in your current plan." });
}
