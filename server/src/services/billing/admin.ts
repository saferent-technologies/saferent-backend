import { Prisma } from "@prisma/client";
import { z } from "zod";
import { encryptText } from "../../controllers/identityDocs.controller";
import { BOOLEAN_FEATURES, DEFAULT_BILLING_SETTINGS, FAMILIES, NUMBER_FEATURES, type BillingSettings, type Family, type FeatureMap } from "../../lib/billing/catalog";
import { COUPON_AUDIENCES, COUPON_TYPES, CODE_PATTERN, needsApproval, normalizeCode } from "../../lib/billing/coupons";
import { addDays, addMonths, extendEnd, graceEnd, istDate, startOfIstDay } from "../../lib/billing/dates";
import { isTestKey } from "../../lib/razorpay";
import { notify } from "../../lib/notify";
import { prisma } from "../../lib/prisma";
import { billingMe } from "./account";
import { razorpayCreds } from "./gateway";
import { refreshListingVisibility, syncListingVisibility } from "./hooks";
import { billingSettings, saveBillingSettings } from "./settings";
import { versionData } from "./seed";
import { activeVersion, num, planWithVersion, versionPeriods } from "./state";

/*
 * Staff billing (portal). Every write goes to billing_audit_log with the staff id, before / after and
 * the reason. Limits: support can extend up to support_extend_limit_days, sales can grant trials up to
 * sales_trial_limit_days; billing.subscriptions.manage has no limit. Coupons above the approval limit
 * need a second person with billing.coupons.approve.
 */

export class AdminError extends Error {
  constructor(
    public readonly code: "NOT_FOUND" | "INVALID" | "LIMIT" | "STATE" | "SELF_APPROVAL" | "CONFLICT",
    message: string,
  ) {
    super(message);
  }
}

type Json = Prisma.InputJsonValue;
const jsonSafe = (v: unknown): Json => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? Number(x) : x))) as Json;

export async function billingAudit(tx: Prisma.TransactionClient | typeof prisma, staffId: string, action: string, entity: string, entityId: string | null, before: unknown, after: unknown, reason?: string | null) {
  await tx.billingAuditLog.create({ data: { staffUserId: staffId, action, entity, entityId, before: before == null ? Prisma.DbNull : jsonSafe(before), after: after == null ? Prisma.DbNull : jsonSafe(after), reason: reason?.slice(0, 500) ?? null } });
}

// ───── Dashboard ─────

const monthStart = (d: Date, back = 0) => startOfIstDay(addMonths(`${istDate(d).slice(0, 7)}-01`, -back));

export async function dashboard(now = new Date()) {
  const s = await billingSettings();
  const thisMonth = monthStart(now);
  const lastMonth = monthStart(now, 1);
  const in7 = startOfIstDay(addDays(istDate(now), 8));
  const in30 = startOfIstDay(addDays(istDate(now), 31));
  const day = new Date(now.getTime() - 86_400_000);
  const [subs, versions, revThis, revLast, refundsThis, renew7, renew30, grace, expired30, failed24, pendingRefunds, webhookFailed, freeInUse, newPaid, creds] = await Promise.all([
    prisma.billingSubscription.groupBy({ by: ["planVersionId", "status"], where: { status: { in: ["ACTIVE", "GRACE"] } }, _count: { _all: true } }),
    prisma.billingPlanVersion.findMany({ include: { plan: true } }),
    prisma.billingOrder.aggregate({ where: { status: "PAID", paidAt: { gte: thisMonth } }, _sum: { totalPaise: true, taxablePaise: true }, _count: { _all: true } }),
    prisma.billingOrder.aggregate({ where: { status: "PAID", paidAt: { gte: lastMonth, lt: thisMonth } }, _sum: { totalPaise: true }, _count: { _all: true } }),
    prisma.billingRefund.aggregate({ where: { status: "PROCESSED", processedAt: { gte: thisMonth } }, _sum: { amountPaise: true }, _count: { _all: true } }),
    prisma.billingSubscription.count({ where: { status: "ACTIVE", endsAt: { gte: now, lt: in7 } } }),
    prisma.billingSubscription.count({ where: { status: "ACTIVE", endsAt: { gte: now, lt: in30 } } }),
    prisma.billingSubscription.count({ where: { status: "GRACE" } }),
    prisma.billingSubscriptionEvent.count({ where: { type: "expired", createdAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } } }),
    prisma.billingPayment.count({ where: { status: "FAILED", createdAt: { gte: day } } }),
    prisma.billingRefund.count({ where: { status: "PENDING" } }),
    prisma.billingWebhookEvent.count({ where: { status: "FAILED", createdAt: { gte: day } } }),
    prisma.billingFreeSlot.count({ where: { status: "IN_USE" } }),
    prisma.billingOrder.count({ where: { status: "PAID", purpose: "NEW", paidAt: { gte: thisMonth }, totalPaise: { gt: 0 } } }),
    razorpayCreds(),
  ]);
  const byPlan = new Map<string, { code: string; name: string; family: string; active: number; grace: number }>();
  for (const g of subs) {
    const v = versions.find((x) => x.id === g.planVersionId);
    const code = v?.plan.code ?? "UNKNOWN";
    const row = byPlan.get(code) ?? { code, name: v?.plan.name ?? code, family: v?.plan.family ?? "", active: 0, grace: 0 };
    if (g.status === "ACTIVE") row.active += g._count._all;
    else row.grace += g._count._all;
    byPlan.set(code, row);
  }
  return {
    enforcement: s.enforce,
    gateway: { configured: !!creds, mode: creds ? (isTestKey(creds.keyId) ? "TEST" : "LIVE") : null, webhookSecretSet: !!creds?.webhookSecret },
    revenue: {
      thisMonthPaise: num(revThis._sum.totalPaise),
      thisMonthTaxablePaise: num(revThis._sum.taxablePaise),
      thisMonthOrders: revThis._count._all,
      lastMonthPaise: num(revLast._sum.totalPaise),
      lastMonthOrders: revLast._count._all,
      refundsThisMonthPaise: num(refundsThis._sum.amountPaise),
      refundsThisMonth: refundsThis._count._all,
      newPaidThisMonth: newPaid,
    },
    plans: [...byPlan.values()],
    renewals: { next7Days: renew7, next30Days: renew30, inGrace: grace, expiredLast30Days: expired30 },
    attention: { failedPayments24h: failed24, pendingRefunds, webhookFailures24h: webhookFailed },
    freeSlotsInUse: freeInUse,
  };
}

// ───── Plans and add-ons ─────

export async function listPlans() {
  const plans = await prisma.billingPlan.findMany({ orderBy: [{ family: "asc" }, { sortOrder: "asc" }], include: { versions: { orderBy: { version: "desc" } } } });
  const counts = await prisma.billingSubscription.groupBy({ by: ["planVersionId"], where: { status: { in: ["ACTIVE", "GRACE"] } }, _count: { _all: true } });
  const addons = await prisma.billingAddon.findMany({ orderBy: { code: "asc" } });
  const now = new Date();
  return {
    plans: plans.map((p) => {
      const current = p.versions.find((v) => v.effectiveFrom <= now) ?? null;
      const upcoming = p.versions.find((v) => v.effectiveFrom > now) ?? null;
      const shape = (v: (typeof p.versions)[number]) => ({ id: v.id, version: v.version, unitLimit: v.unitLimit, features: v.features, periods: versionPeriods(v), effectiveFrom: v.effectiveFrom, createdAt: v.createdAt, subscribers: counts.find((c) => c.planVersionId === v.id)?._count._all ?? 0 });
      const subscribers = p.versions.reduce((n, v) => n + (counts.find((c) => c.planVersionId === v.id)?._count._all ?? 0), 0);
      return { code: p.code, name: p.name, family: p.family, description: p.description, isActive: p.isActive, sortOrder: p.sortOrder, subscribers, current: current ? shape(current) : null, upcoming: upcoming ? shape(upcoming) : null, versions: p.versions.map(shape) };
    }),
    addons: addons.map((a) => ({ code: a.code, name: a.name, pricePaise: num(a.pricePaise), isActive: a.isActive, meta: a.meta })),
    featureKeys: { boolean: BOOLEAN_FEATURES, number: NUMBER_FEATURES },
  };
}

const planFields = {
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).nullable(),
  isActive: z.boolean(),
  /** Bigger plans get a higher number (moving up is an upgrade). */
  sortOrder: z.number().int().min(0).max(100),
  unitLimit: z.number().int().min(1).max(100_000).nullable(),
  features: z.record(z.string(), z.union([z.boolean(), z.number().int().min(0).max(1000)])),
  periods: z.array(z.object({ months: z.number().int().min(1).max(36), pricePaise: z.number().int().min(100).max(100_000_000) }).strict()).min(1).max(6),
  reason: z.string().trim().min(5).max(500),
};

export const planEditSchema = z
  .object({
    ...planFields,
    /** New prices from this date (default now). Existing subscriptions keep their version until renewal. */
    effectiveFrom: z.coerce.date().optional(),
  })
  .strict();

export const planCreateSchema = z
  .object({
    ...planFields,
    code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,29}$/, "Use 2 to 30 capital letters, numbers or _ (for example PG_PLUS)."),
    family: z.enum(FAMILIES),
  })
  .strict();

function cleanPlan(input: { features: Record<string, boolean | number>; periods: Array<{ months: number; pricePaise: number }> }) {
  const features: Record<string, boolean | number> = {};
  for (const k of BOOLEAN_FEATURES) features[k] = input.features[k] === true;
  for (const k of NUMBER_FEATURES) features[k] = typeof input.features[k] === "number" ? (input.features[k] as number) : 0;
  const months = input.periods.map((p) => p.months);
  if (new Set(months).size !== months.length) throw new AdminError("INVALID", "Each period can appear only once.");
  const periods = [...input.periods].sort((a, b) => a.months - b.months);
  return { features: features as FeatureMap, periods };
}

/** New plan (version 1, live now). */
export async function createPlan(staffId: string, input: z.infer<typeof planCreateSchema>) {
  if (await prisma.billingPlan.findUnique({ where: { code: input.code } })) throw new AdminError("CONFLICT", "A plan with this code already exists.");
  const { features, periods } = cleanPlan(input);
  return prisma.$transaction(async (tx) => {
    const plan = await tx.billingPlan.create({ data: { code: input.code, name: input.name, family: input.family, description: input.description, isActive: input.isActive, sortOrder: input.sortOrder } });
    await tx.billingPlanVersion.create({ data: versionData(plan.id, 1, input.unitLimit, features, periods, new Date(), staffId) });
    await billingAudit(tx, staffId, "plan.create", "plan", input.code, null, { family: input.family, name: input.name, unitLimit: input.unitLimit, features, periods, isActive: input.isActive }, input.reason);
    return { code: input.code, version: 1 };
  });
}

/** Saves a plan. Price / feature / limit changes create a new version; name / order / shown change in place. */
export async function savePlan(staffId: string, code: string, input: z.infer<typeof planEditSchema>) {
  const plan = await prisma.billingPlan.findUnique({ where: { code }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } });
  if (!plan) throw new AdminError("NOT_FOUND", "Plan not found.");
  const { features, periods } = cleanPlan(input);
  const last = plan.versions[0];
  const pricing = { unitLimit: input.unitLimit, features, periods };
  const before = last ? { unitLimit: last.unitLimit, features: last.features, periods: versionPeriods(last) } : null;
  const changed = !last || last.pricingModel !== "FLAT" || JSON.stringify(jsonSafe(before)) !== JSON.stringify(jsonSafe(pricing));
  return prisma.$transaction(async (tx) => {
    await tx.billingPlan.update({ where: { id: plan.id }, data: { name: input.name, description: input.description, isActive: input.isActive, sortOrder: input.sortOrder } });
    let version = last?.version ?? 0;
    if (changed) {
      version += 1;
      await tx.billingPlanVersion.create({ data: versionData(plan.id, version, input.unitLimit, features, periods, input.effectiveFrom ?? new Date(), staffId) });
    }
    await billingAudit(tx, staffId, changed ? "plan.new_version" : "plan.update", "plan", code, { name: plan.name, isActive: plan.isActive, sortOrder: plan.sortOrder, ...before }, { name: input.name, isActive: input.isActive, sortOrder: input.sortOrder, ...(changed ? { version, ...pricing } : {}) }, input.reason);
    return { code, version, newVersion: changed };
  });
}

export const addonEditSchema = z.object({ name: z.string().trim().min(2).max(80), pricePaise: z.number().int().min(0).max(100_000_000), isActive: z.boolean(), reason: z.string().trim().min(5).max(500) }).strict();
export async function saveAddon(staffId: string, code: string, input: z.infer<typeof addonEditSchema>) {
  const a = await prisma.billingAddon.findUnique({ where: { code } });
  if (!a) throw new AdminError("NOT_FOUND", "Add-on not found.");
  await prisma.$transaction(async (tx) => {
    await tx.billingAddon.update({ where: { code }, data: { name: input.name, pricePaise: BigInt(input.pricePaise), isActive: input.isActive } });
    await billingAudit(tx, staffId, "addon.update", "addon", code, { name: a.name, pricePaise: num(a.pricePaise), isActive: a.isActive }, { name: input.name, pricePaise: input.pricePaise, isActive: input.isActive }, input.reason);
  });
}

// ───── Coupons ─────

export const couponSchema = z
  .object({
    code: z.string().trim().toUpperCase().regex(CODE_PATTERN, "Use 4 to 20 letters or numbers."),
    title: z.string().trim().min(2).max(80),
    description: z.string().trim().max(300).nullable().optional(),
    type: z.enum(COUPON_TYPES),
    percentOff: z.number().int().min(1).max(100).nullable().optional(),
    maxDiscountPaise: z.number().int().min(0).nullable().optional(),
    flatOffPaise: z.number().int().min(1).nullable().optional(),
    extraDays: z.number().int().min(1).max(365).nullable().optional(),
    freePlanCode: z.string().trim().max(30).nullable().optional(),
    freePlanDays: z.number().int().min(1).max(365).nullable().optional(),
    freeAddons: z.array(z.object({ code: z.string().trim().min(2).max(40), quantity: z.number().int().min(1).max(100) }).strict()).max(5).nullable().optional(),
    audience: z.enum(COUPON_AUDIENCES),
    segmentRules: z
      .object({ roles: z.array(z.string()).optional(), propertyKinds: z.array(z.enum(["PG", "RESIDENTIAL"])).optional(), cities: z.array(z.string().trim().max(60)).max(20).optional(), joinedWithinDays: z.number().int().min(1).optional(), expiredMoreThanDays: z.number().int().min(1).optional(), neverPaid: z.boolean().optional() })
      .strict()
      .nullable()
      .optional(),
    validFrom: z.coerce.date(),
    validTo: z.coerce.date(),
    planCodes: z.array(z.string().trim().max(30)).max(10).nullable().optional(),
    periodMonths: z.array(z.number().int().min(1).max(60)).max(6).nullable().optional(),
    addonCodes: z.array(z.string().trim().max(40)).max(10).nullable().optional(),
    minAmountPaise: z.number().int().min(0).default(0),
    appliesTo: z.enum(["FIRST_PERIOD", "N_RENEWALS"]).default("FIRST_PERIOD"),
    renewalsCount: z.number().int().min(1).max(10).nullable().optional(),
    maxRedemptionsTotal: z.number().int().min(1).nullable().optional(),
    maxRedemptionsPerUser: z.number().int().min(1).max(10).default(1),
    firstPurchaseOnly: z.boolean().default(false),
    saveAsDraft: z.boolean().default(false),
  })
  .strict();
type CouponInput = z.infer<typeof couponSchema>;

function validateCoupon(c: CouponInput) {
  if (c.validTo <= c.validFrom) throw new AdminError("INVALID", "The end date must be after the start date.");
  if (c.type === "PERCENT" && !c.percentOff) throw new AdminError("INVALID", "Enter the percent off.");
  if (c.type === "FLAT" && !c.flatOffPaise) throw new AdminError("INVALID", "Enter the flat amount off.");
  if (c.type === "EXTRA_DAYS" && !c.extraDays) throw new AdminError("INVALID", "Enter the extra days.");
  if (c.type === "FREE_PLAN" && (!c.freePlanCode || !c.freePlanDays)) throw new AdminError("INVALID", "Choose the free plan and days.");
  if (c.type === "FREE_ADDON" && !c.freeAddons?.length) throw new AdminError("INVALID", "Add at least one free add-on.");
  if (c.audience === "SEGMENT" && !c.segmentRules) throw new AdminError("INVALID", "Add the segment rules.");
  if (c.appliesTo === "N_RENEWALS" && !c.renewalsCount) throw new AdminError("INVALID", "Enter how many renewals the coupon covers.");
}

function couponData(c: CouponInput) {
  const nul = <T>(v: T | null | undefined) => (v == null ? null : v);
  const j = (v: unknown) => (v == null || (Array.isArray(v) && !v.length) ? Prisma.DbNull : (v as Json));
  return {
    title: c.title,
    description: nul(c.description),
    type: c.type,
    percentOff: c.type === "PERCENT" ? nul(c.percentOff) : null,
    maxDiscountPaise: c.type === "PERCENT" && c.maxDiscountPaise != null ? BigInt(c.maxDiscountPaise) : null,
    flatOffPaise: c.type === "FLAT" && c.flatOffPaise != null ? BigInt(c.flatOffPaise) : null,
    extraDays: c.type === "EXTRA_DAYS" ? nul(c.extraDays) : null,
    freePlanCode: c.type === "FREE_PLAN" ? nul(c.freePlanCode) : null,
    freePlanDays: c.type === "FREE_PLAN" ? nul(c.freePlanDays) : null,
    freeAddons: c.type === "FREE_ADDON" ? j(c.freeAddons) : Prisma.DbNull,
    audience: c.audience,
    segmentRules: c.audience === "SEGMENT" ? j(c.segmentRules) : Prisma.DbNull,
    validFrom: c.validFrom,
    validTo: c.validTo,
    planCodes: j(c.planCodes),
    periodMonths: j(c.periodMonths),
    addonCodes: j(c.addonCodes),
    minAmountPaise: BigInt(c.minAmountPaise),
    appliesTo: c.appliesTo,
    renewalsCount: c.appliesTo === "N_RENEWALS" ? nul(c.renewalsCount) : null,
    maxRedemptionsTotal: nul(c.maxRedemptionsTotal),
    maxRedemptionsPerUser: c.maxRedemptionsPerUser,
    firstPurchaseOnly: c.firstPurchaseOnly,
  };
}

export function presentCoupon(c: Prisma.BillingCouponGetPayload<object>) {
  return { ...c, maxDiscountPaise: c.maxDiscountPaise == null ? null : num(c.maxDiscountPaise), flatOffPaise: c.flatOffPaise == null ? null : num(c.flatOffPaise), minAmountPaise: num(c.minAmountPaise) };
}

export async function createCoupon(staffId: string, input: CouponInput) {
  validateCoupon(input);
  const s = await billingSettings();
  const code = normalizeCode(input.code);
  if (await prisma.billingCoupon.findUnique({ where: { code } })) throw new AdminError("CONFLICT", "A coupon with this code already exists.");
  const big = needsApproval({ type: input.type, percentOff: input.percentOff ?? null, maxDiscountPaise: input.maxDiscountPaise ?? null, flatOffPaise: input.flatOffPaise ?? null }, s.approval_limit_paise);
  const status = input.saveAsDraft ? "DRAFT" : big ? "PENDING_APPROVAL" : "ACTIVE";
  return prisma.$transaction(async (tx) => {
    const c = await tx.billingCoupon.create({ data: { ...couponData(input), code, status, createdById: staffId } });
    await billingAudit(tx, staffId, "coupon.create", "coupon", c.id, null, presentCoupon(c));
    return presentCoupon(c);
  });
}

/** Edit: DRAFT / PENDING / PAUSED may change everything; ACTIVE only title, description, end date and limits. */
export async function updateCoupon(staffId: string, id: string, input: CouponInput) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  validateCoupon(input);
  if (c.status === "EXPIRED" || c.status === "ARCHIVED") throw new AdminError("STATE", "This coupon can't be edited any more.");
  const s = await billingSettings();
  let data: Prisma.BillingCouponUpdateInput;
  let status = c.status;
  if (c.status === "ACTIVE") {
    data = { title: input.title, description: input.description ?? null, validTo: input.validTo, maxRedemptionsTotal: input.maxRedemptionsTotal ?? null, maxRedemptionsPerUser: input.maxRedemptionsPerUser };
  } else {
    data = couponData(input);
    const big = needsApproval({ type: input.type, percentOff: input.percentOff ?? null, maxDiscountPaise: input.maxDiscountPaise ?? null, flatOffPaise: input.flatOffPaise ?? null }, s.approval_limit_paise);
    if (c.status !== "PAUSED") status = input.saveAsDraft ? "DRAFT" : big ? "PENDING_APPROVAL" : "ACTIVE";
    else if (big && !c.approvedById) status = "PENDING_APPROVAL";
    data.status = status;
    if (status === "PENDING_APPROVAL") data.approvedById = null;
  }
  return prisma.$transaction(async (tx) => {
    const u = await tx.billingCoupon.update({ where: { id }, data });
    await billingAudit(tx, staffId, "coupon.update", "coupon", id, presentCoupon(c), presentCoupon(u));
    return presentCoupon(u);
  });
}

export async function approveCoupon(staffId: string, id: string, reason: string | null) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  if (c.status !== "PENDING_APPROVAL") throw new AdminError("STATE", "This coupon isn't waiting for approval.");
  if (c.createdById === staffId) throw new AdminError("SELF_APPROVAL", "Someone else must approve a coupon you created.");
  await prisma.$transaction(async (tx) => {
    await tx.billingCoupon.update({ where: { id }, data: { status: "ACTIVE", approvedById: staffId, approvedAt: new Date() } });
    await billingAudit(tx, staffId, "coupon.approve", "coupon", id, { status: c.status }, { status: "ACTIVE" }, reason);
  });
}

export async function setCouponStatus(staffId: string, id: string, to: "ACTIVE" | "PAUSED" | "ARCHIVED", reason: string | null, canApprove: boolean) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  const allowed: Record<string, string[]> = { ACTIVE: ["PAUSED", "DRAFT"], PAUSED: ["ACTIVE"], ARCHIVED: ["DRAFT", "PAUSED", "ACTIVE", "EXPIRED", "PENDING_APPROVAL"] };
  if (!allowed[to]!.includes(c.status)) throw new AdminError("STATE", `A ${c.status.toLowerCase().replace("_", " ")} coupon can't be moved to ${to.toLowerCase()}.`);
  if (to === "ACTIVE" && c.validTo < new Date()) throw new AdminError("STATE", "This coupon has ended. Change its end date first.");
  if (to === "ACTIVE" && c.status === "DRAFT") {
    const s = await billingSettings();
    const big = needsApproval({ type: c.type as never, percentOff: c.percentOff, maxDiscountPaise: c.maxDiscountPaise == null ? null : num(c.maxDiscountPaise), flatOffPaise: c.flatOffPaise == null ? null : num(c.flatOffPaise) }, s.approval_limit_paise);
    if (big && !c.approvedById) {
      await prisma.$transaction(async (tx) => {
        await tx.billingCoupon.update({ where: { id }, data: { status: "PENDING_APPROVAL" } });
        await billingAudit(tx, staffId, "coupon.submit", "coupon", id, { status: c.status }, { status: "PENDING_APPROVAL" }, reason);
      });
      return "PENDING_APPROVAL";
    }
  }
  void canApprove;
  await prisma.$transaction(async (tx) => {
    await tx.billingCoupon.update({ where: { id }, data: { status: to } });
    await billingAudit(tx, staffId, `coupon.${to.toLowerCase()}`, "coupon", id, { status: c.status }, { status: to }, reason);
  });
  return to;
}

export async function couponDetail(id: string) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  const [redemptions, assigned, people] = await Promise.all([
    prisma.billingCouponRedemption.findMany({ where: { couponId: id }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.billingCouponAssignment.count({ where: { couponId: id } }),
    prisma.user.findMany({ where: { id: { in: [c.createdById, ...(c.approvedById ? [c.approvedById] : [])] } }, select: { id: true, fullName: true } }),
  ]);
  const users = await prisma.user.findMany({ where: { id: { in: redemptions.map((r) => r.userId) } }, select: { id: true, fullName: true, phoneNumber: true } });
  const totalDiscount = redemptions.filter((r) => r.status === "REDEEMED").reduce((a, r) => a + num(r.discountPaise), 0);
  return {
    coupon: presentCoupon(c),
    createdBy: people.find((p) => p.id === c.createdById)?.fullName ?? null,
    approvedBy: c.approvedById ? (people.find((p) => p.id === c.approvedById)?.fullName ?? null) : null,
    assigned,
    totalDiscountPaise: totalDiscount,
    redemptions: redemptions.map((r) => ({ id: r.id, status: r.status, discountPaise: num(r.discountPaise), orderId: r.orderId, createdAt: r.createdAt, user: users.find((u) => u.id === r.userId) ?? null })),
  };
}

/** ASSIGNED coupons: give it to landlords by phone (they get an "offer for you" notification). */
export async function assignCoupon(staffId: string, id: string, phones: string[]) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  if (c.audience !== "ASSIGNED") throw new AdminError("STATE", "Only coupons for chosen landlords can be assigned.");
  const users = await prisma.user.findMany({ where: { phoneNumber: { in: phones }, deletedAt: null }, select: { id: true, phoneNumber: true } });
  const found = new Set(users.map((u) => u.phoneNumber));
  const missing = phones.filter((p) => !found.has(p));
  await prisma.billingCouponAssignment.createMany({ data: users.map((u) => ({ couponId: id, userId: u.id })), skipDuplicates: true });
  await billingAudit(prisma, staffId, "coupon.assign", "coupon", id, null, { users: users.map((u) => u.id) });
  if (c.status === "ACTIVE") {
    for (const u of users) {
      await notify(u.id, "An offer for you", `${c.title}. Use code ${c.code} when you buy or renew a plan.`, "/billing", undefined, { type: "OFFER_FOR_YOU" });
      await prisma.billingCouponAssignment.update({ where: { couponId_userId: { couponId: id, userId: u.id } }, data: { notifiedAt: new Date() } });
    }
  }
  return { assigned: users.length, notFound: missing.length };
}

// ───── Landlords: subscriptions, trials, free slot ─────

export async function customerDetail(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, fullName: true, phoneNumber: true, email: true, createdAt: true, city: true } });
  if (!user) throw new AdminError("NOT_FOUND", "User not found.");
  const [me, subs, orders, slots] = await Promise.all([
    billingMe(userId),
    prisma.billingSubscription.findMany({ where: { userId }, select: { id: true } }),
    prisma.billingOrder.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50, include: { payments: true } }),
    prisma.billingFreeSlot.findMany({ where: { userId }, orderBy: { createdAt: "desc" } }),
  ]);
  const events = await prisma.billingSubscriptionEvent.findMany({ where: { subscriptionId: { in: subs.map((s) => s.id) } }, orderBy: { createdAt: "desc" }, take: 100 });
  const invoices = await prisma.billingInvoice.findMany({ where: { userId }, select: { id: true, orderId: true, number: true } });
  return {
    user,
    billing: me,
    events: events.map((e) => ({ id: e.id, type: e.type, data: e.data, actorType: e.actorType, createdAt: e.createdAt })),
    orders: orders.map((o) => ({
      id: o.id,
      purpose: o.purpose,
      family: o.family,
      status: o.status,
      title: ((o.items as { planName?: string; addonName?: string }).planName ?? (o.items as { addonName?: string }).addonName) || o.purpose,
      totalPaise: num(o.totalPaise),
      createdAt: o.createdAt,
      paidAt: o.paidAt,
      payments: o.payments.map((p) => ({ id: p.id, method: p.method, status: p.status, amountPaise: num(p.amountPaise), refundedPaise: num(p.refundedPaise), source: p.source })),
      invoice: invoices.find((i) => i.orderId === o.id) ?? null,
    })),
    freeSlots: slots.map((s) => ({ id: s.id, status: s.status, kind: s.kind, propertyId: s.propertyId, startedAt: s.startedAt, listingEndsAt: s.listingEndsAt, firstLeaseId: s.firstLeaseId, usedUpReason: s.usedUpReason, resetReason: s.resetReason, createdAt: s.createdAt })),
  };
}

export async function listSubscriptions(q: { q?: string; status?: string; family?: string; skip: number; take: number }) {
  const and: Prisma.BillingSubscriptionWhereInput[] = [];
  if (q.status) and.push({ status: q.status });
  if (q.family) and.push({ family: q.family });
  if (q.q) {
    const people = await prisma.user.findMany({ where: { OR: [{ fullName: { contains: q.q } }, { phoneNumber: { contains: q.q } }, { email: { contains: q.q } }] }, select: { id: true }, take: 200 });
    and.push({ userId: { in: people.map((p) => p.id) } });
  }
  const where = and.length ? { AND: and } : {};
  const [rows, total] = await Promise.all([prisma.billingSubscription.findMany({ where, orderBy: { endsAt: "asc" }, skip: q.skip, take: q.take }), prisma.billingSubscription.count({ where })]);
  const [users, versions] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, fullName: true, phoneNumber: true } }),
    prisma.billingPlanVersion.findMany({ where: { id: { in: rows.map((r) => r.planVersionId) } }, include: { plan: true } }),
  ]);
  return {
    items: rows.map((r) => {
      const v = versions.find((x) => x.id === r.planVersionId);
      return { id: r.id, user: users.find((u) => u.id === r.userId) ?? { id: r.userId, fullName: null, phoneNumber: null }, family: r.family, planCode: v?.plan.code ?? null, planName: v?.plan.name ?? null, version: v?.version ?? null, status: r.status, startsAt: r.startsAt, endsAt: r.endsAt, graceEndsAt: r.graceEndsAt, source: r.source, cancelAtPeriodEnd: r.cancelAtPeriodEnd };
    }),
    total,
  };
}

/** Find any landlord (with or without a plan) by name, phone or email. */
export async function findLandlords(q: string) {
  if (q.trim().length < 3) return [];
  const users = await prisma.user.findMany({
    where: { AND: [{ OR: [{ role: "LANDLORD" }, { extraRoles: { some: { role: "LANDLORD" } } }] }, { OR: [{ fullName: { contains: q } }, { phoneNumber: { contains: q } }, { email: { contains: q } }] }] },
    select: { id: true, fullName: true, phoneNumber: true, city: true },
    take: 20,
  });
  const subs = await prisma.billingSubscription.findMany({ where: { userId: { in: users.map((u) => u.id) } }, select: { userId: true, family: true, status: true } });
  return users.map((u) => ({ ...u, plans: subs.filter((s) => s.userId === u.id).map((s) => ({ family: s.family, status: s.status })) }));
}

export const extendSchema = z.object({ family: z.enum(FAMILIES), days: z.number().int().min(1).max(365), reason: z.string().trim().min(5).max(500) }).strict();
export async function extendPlan(staffId: string, userId: string, input: z.infer<typeof extendSchema>, unlimited: boolean) {
  const s = await billingSettings();
  if (!unlimited && input.days > s.support_extend_limit_days) throw new AdminError("LIMIT", `You can extend by up to ${s.support_extend_limit_days} days.`);
  const sub = await prisma.billingSubscription.findUnique({ where: { userId_family: { userId, family: input.family } } });
  if (!sub) throw new AdminError("NOT_FOUND", "This landlord has no plan of this kind. Grant a trial instead.");
  if (sub.status === "CANCELLED") throw new AdminError("STATE", "This plan was cancelled. Grant a trial instead.");
  const now = new Date();
  // Expired plans restart from today; live plans extend from their end date.
  const from = sub.endsAt > now ? sub.endsAt : now;
  const endsAt = extendEnd(from, input.days);
  await prisma.$transaction(async (tx) => {
    await tx.billingSubscription.update({ where: { id: sub.id }, data: { endsAt, graceEndsAt: graceEnd(endsAt, s.grace_days), status: "ACTIVE" } });
    await tx.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: "extended", data: { days: input.days, reason: input.reason }, actorType: "STAFF", actorId: staffId } });
    await billingAudit(tx, staffId, "subscription.extend", "subscription", sub.id, { status: sub.status, endsAt: sub.endsAt }, { status: "ACTIVE", endsAt, days: input.days }, input.reason);
  });
  await notify(userId, "Your plan was extended", `SafeRent added ${input.days} day${input.days === 1 ? "" : "s"} to your plan.`, "/billing", undefined, { type: "PLAN_EXTENDED" });
  await refreshListingVisibility(userId);
  return { endsAt };
}

export const trialSchema = z.object({ planCode: z.string().trim().min(2).max(30), days: z.number().int().min(1).max(365), reason: z.string().trim().min(5).max(500), complimentary: z.boolean().default(false) }).strict();
/** Trial (sales, with a limit) or complimentary plan (billing.subscriptions.manage, no limit). */
export async function grantTrial(staffId: string, userId: string, input: z.infer<typeof trialSchema>, unlimited: boolean) {
  const s = await billingSettings();
  if (input.complimentary && !unlimited) throw new AdminError("LIMIT", "You can't grant complimentary plans.");
  if (!unlimited && input.days > s.sales_trial_limit_days) throw new AdminError("LIMIT", `Trials can be up to ${s.sales_trial_limit_days} days.`);
  const isLandlord = await prisma.user.count({ where: { id: userId, OR: [{ role: "LANDLORD" }, { extraRoles: { some: { role: "LANDLORD" } } }] } });
  if (!isLandlord) throw new AdminError("INVALID", "Trials are for landlord accounts.");
  const pv = await planWithVersion(input.planCode);
  if (!pv) throw new AdminError("NOT_FOUND", "Plan not found.");
  const family = pv.plan.family as Family;
  const sub = await prisma.billingSubscription.findUnique({ where: { userId_family: { userId, family } } });
  if (sub && (sub.status === "ACTIVE" || sub.status === "GRACE")) throw new AdminError("STATE", "This landlord already has a live plan of this kind. Extend it instead.");
  if (!unlimited && sub && (await prisma.billingSubscriptionEvent.count({ where: { subscriptionId: sub.id, type: "complimentary_granted", data: { path: "$.trial", equals: true } } }))) {
    throw new AdminError("STATE", "This landlord has already had a trial.");
  }
  const now = new Date();
  const endsAt = extendEnd(now, input.days);
  const data = { planVersionId: pv.version.id, status: "ACTIVE", seats: 0, periodMonths: 0, startsAt: now, endsAt, graceEndsAt: graceEnd(endsAt, s.grace_days), periodPaidPaise: BigInt(0), source: "COMPLIMENTARY", cancelAtPeriodEnd: false, scheduledChange: Prisma.DbNull, paidFeatureUsedAt: null };
  await prisma.$transaction(async (tx) => {
    const saved = sub ? await tx.billingSubscription.update({ where: { id: sub.id }, data }) : await tx.billingSubscription.create({ data: { ...data, userId, family } });
    await tx.billingSubscriptionEvent.create({ data: { subscriptionId: saved.id, type: "complimentary_granted", data: { days: input.days, planVersionId: pv.version.id, trial: !input.complimentary, reason: input.reason }, actorType: "STAFF", actorId: staffId } });
    await billingAudit(tx, staffId, input.complimentary ? "subscription.complimentary" : "subscription.trial", "subscription", saved.id, sub ? { status: sub.status, endsAt: sub.endsAt } : null, { planCode: pv.plan.code, days: input.days, endsAt }, input.reason);
  });
  await notify(userId, input.complimentary ? "A plan was added for you" : "Your free trial has started", `${pv.plan.name} is active for ${input.days} days.`, "/billing", undefined, { type: "PLAN_TRIAL" });
  await refreshListingVisibility(userId);
  return { endsAt };
}

export const staffCancelSchema = z.object({ family: z.enum(FAMILIES), immediate: z.boolean(), reason: z.string().trim().min(5).max(500) }).strict();
export async function staffCancel(staffId: string, userId: string, input: z.infer<typeof staffCancelSchema>) {
  const sub = await prisma.billingSubscription.findUnique({ where: { userId_family: { userId, family: input.family } } });
  if (!sub || !(sub.status === "ACTIVE" || sub.status === "GRACE")) throw new AdminError("STATE", "There's no live plan to cancel.");
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.billingSubscription.update({ where: { id: sub.id }, data: input.immediate ? { status: "CANCELLED", endsAt: now, graceEndsAt: now, autoRenew: false } : { cancelAtPeriodEnd: true, autoRenew: false } });
    await tx.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: "cancelled", data: { immediate: input.immediate, reason: input.reason }, actorType: "STAFF", actorId: staffId } });
    await billingAudit(tx, staffId, "subscription.cancel", "subscription", sub.id, { status: sub.status, endsAt: sub.endsAt }, { immediate: input.immediate }, input.reason);
  });
  if (input.immediate) await refreshListingVisibility(userId);
}

export async function resetFreeSlot(staffId: string, userId: string, reason: string) {
  const row = await prisma.billingFreeSlot.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } });
  if (!row) throw new AdminError("NOT_FOUND", "This landlord hasn't used the free property yet.");
  if (row.status === "RESET" || row.status === "AVAILABLE") throw new AdminError("STATE", "The free property chance is already available.");
  await prisma.$transaction(async (tx) => {
    await tx.billingFreeSlot.update({ where: { id: row.id }, data: { status: "RESET", resetById: staffId, resetReason: reason.slice(0, 300) } });
    await billingAudit(tx, staffId, "free_slot.reset", "free_slot", row.id, { status: row.status, propertyId: row.propertyId }, { status: "RESET" }, reason);
  });
  await notify(userId, "Free property available again", "SafeRent reset your free property. Your next new property can use it.", "/billing", undefined, { type: "FREE_SLOT_RESET" });
}

// ───── Payments, refunds, invoices ─────

export async function listPayments(q: { q?: string; status?: string; skip: number; take: number }) {
  const and: Prisma.BillingOrderWhereInput[] = [];
  if (q.status) and.push({ status: q.status });
  if (q.q) {
    const people = await prisma.user.findMany({ where: { OR: [{ fullName: { contains: q.q } }, { phoneNumber: { contains: q.q } }] }, select: { id: true }, take: 200 });
    and.push({ OR: [{ userId: { in: people.map((p) => p.id) } }, { gatewayOrderId: q.q }, { payments: { some: { gatewayPaymentId: q.q } } }] });
  }
  const where = and.length ? { AND: and } : {};
  const [rows, total] = await Promise.all([prisma.billingOrder.findMany({ where, orderBy: { createdAt: "desc" }, skip: q.skip, take: q.take, include: { payments: { include: { refunds: true } } } }), prisma.billingOrder.count({ where })]);
  const [users, invoices] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, fullName: true, phoneNumber: true } }),
    prisma.billingInvoice.findMany({ where: { orderId: { in: rows.map((r) => r.id) } }, select: { id: true, orderId: true, number: true } }),
  ]);
  return {
    items: rows.map((o) => {
      const it = o.items as { planName?: string; addonName?: string; periodMonths?: number; quantity?: number };
      return {
        id: o.id,
        user: users.find((u) => u.id === o.userId) ?? { id: o.userId, fullName: null, phoneNumber: null },
        purpose: o.purpose,
        title: it.planName ? `${it.planName}${it.periodMonths ? `, ${it.periodMonths} months` : ""}` : it.addonName ? `${it.addonName} x ${it.quantity ?? 1}` : o.purpose,
        status: o.status,
        gateway: o.gateway,
        gatewayOrderId: o.gatewayOrderId,
        subtotalPaise: num(o.subtotalPaise),
        discountPaise: num(o.discountPaise),
        gstPaise: num(o.gstPaise),
        totalPaise: num(o.totalPaise),
        createdAt: o.createdAt,
        paidAt: o.paidAt,
        invoice: invoices.find((i) => i.orderId === o.id) ?? null,
        payments: o.payments.map((p) => ({ id: p.id, gatewayPaymentId: p.gatewayPaymentId, method: p.method, status: p.status, amountPaise: num(p.amountPaise), refundedPaise: num(p.refundedPaise), failureReason: p.failureReason, refunds: p.refunds.map((r) => ({ id: r.id, amountPaise: num(r.amountPaise), status: r.status, reason: r.reason, createdAt: r.createdAt })) })),
      };
    }),
    total,
  };
}

export async function listInvoices(q: { from?: Date; to?: Date; q?: string; skip: number; take: number }) {
  const where: Prisma.BillingInvoiceWhereInput = { AND: [q.from ? { issuedAt: { gte: q.from } } : {}, q.to ? { issuedAt: { lt: q.to } } : {}, q.q ? { OR: [{ number: { contains: q.q } }, { billedName: { contains: q.q } }] } : {}] };
  const [rows, total] = await Promise.all([prisma.billingInvoice.findMany({ where, orderBy: { issuedAt: "desc" }, skip: q.skip, take: q.take }), prisma.billingInvoice.count({ where })]);
  return { items: rows.map(presentInvoice), total };
}
const presentInvoice = (i: Prisma.BillingInvoiceGetPayload<object>) => ({ id: i.id, number: i.number, userId: i.userId, orderId: i.orderId, billedName: i.billedName, billedGstin: i.billedGstin, placeOfSupply: i.placeOfSupply, sacCode: i.sacCode, taxablePaise: num(i.taxablePaise), cgstPaise: num(i.cgstPaise), sgstPaise: num(i.sgstPaise), igstPaise: num(i.igstPaise), totalPaise: num(i.totalPaise), issuedAt: i.issuedAt });

/** GST report (CSV, rupees with 2 decimals) for a date range (IST days). */
export async function gstCsv(from: Date, to: Date): Promise<string> {
  const rows = await prisma.billingInvoice.findMany({ where: { issuedAt: { gte: from, lt: to } }, orderBy: [{ financialYear: "asc" }, { sequence: "asc" }] });
  const r = (p: bigint) => (Number(p) / 100).toFixed(2);
  const esc = (v: string | null) => (v == null ? "" : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ["Invoice number,Invoice date,Customer name,Customer GSTIN,Place of supply,SAC,Taxable value,CGST,SGST,IGST,Total"];
  for (const i of rows) lines.push([i.number, istDate(i.issuedAt), esc(i.billedName), esc(i.billedGstin), esc(i.placeOfSupply), i.sacCode, r(i.taxablePaise), r(i.cgstPaise), r(i.sgstPaise), r(i.igstPaise), r(i.totalPaise)].join(","));
  return lines.join("\n") + "\n";
}

export async function listWebhooks(q: { status?: string; skip: number; take: number }) {
  const where: Prisma.BillingWebhookEventWhereInput = q.status ? { status: q.status } : {};
  const [rows, total] = await Promise.all([prisma.billingWebhookEvent.findMany({ where, orderBy: { createdAt: "desc" }, skip: q.skip, take: q.take }), prisma.billingWebhookEvent.count({ where })]);
  return { items: rows, total };
}

export async function listAudit(q: { entity?: string; entityId?: string; skip: number; take: number }) {
  const where: Prisma.BillingAuditLogWhereInput = { ...(q.entity ? { entity: q.entity } : {}), ...(q.entityId ? { entityId: q.entityId } : {}) };
  const [rows, total] = await Promise.all([prisma.billingAuditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: q.skip, take: q.take }), prisma.billingAuditLog.count({ where })]);
  const staff = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.staffUserId))] } }, select: { id: true, fullName: true } });
  return { items: rows.map((r) => ({ ...r, staffName: staff.find((s) => s.id === r.staffUserId)?.fullName ?? null })), total };
}

// ───── Settings ─────

export const settingsSchema = z
  .object({
    gst_percent: z.number().min(0).max(28),
    grace_days: z.number().int().min(0).max(30),
    reminder_days: z.array(z.number().int().min(0).max(60)).min(1).max(6),
    refund_window_days: z.number().int().min(0).max(30),
    free_pg_months: z.number().int().min(0).max(24),
    free_pg_beds: z.number().int().min(0).max(100),
    free_listing_days: z.number().int().min(0).max(365),
    free_listing_renewals: z.number().int().min(0).max(5),
    invoice_prefix: z.string().trim().regex(/^[A-Z0-9]{1,6}$/, "Use up to 6 capital letters or numbers."),
    company_name: z.string().trim().min(2).max(120),
    company_address: z.string().trim().max(300),
    company_gstin: z.string().trim().toUpperCase().regex(/^$|^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Enter a valid GSTIN or leave it empty."),
    company_state: z.string().trim().min(2).max(60),
    sac_code: z.string().trim().regex(/^\d{4,8}$/),
    approval_limit_paise: z.number().int().min(0),
    order_expiry_minutes: z.number().int().min(10).max(180),
    support_extend_limit_days: z.number().int().min(0).max(90),
    sales_trial_limit_days: z.number().int().min(0).max(90),
    referral_reward_days: z.number().int().min(0).max(180),
    enforce: z.boolean(),
  })
  .partial()
  .extend({ reason: z.string().trim().min(5).max(500) })
  .strict();

export async function getSettings() {
  const s = await billingSettings();
  const rows = await prisma.billingSetting.findMany({ where: { key: { in: ["razorpay_key_id", "razorpay_key_secret_enc", "razorpay_webhook_secret_enc"] } } });
  const has = (k: string) => !!rows.find((r) => r.key === k && r.value);
  const keyId = (rows.find((r) => r.key === "razorpay_key_id")?.value as string | undefined) ?? null;
  const creds = await razorpayCreds();
  return {
    settings: s,
    defaults: DEFAULT_BILLING_SETTINGS,
    razorpay: {
      source: keyId && has("razorpay_key_secret_enc") ? "PORTAL" : creds ? "ENV" : null,
      keyIdMasked: creds ? `${creds.keyId.slice(0, 9)}…${creds.keyId.slice(-4)}` : null,
      mode: creds ? (isTestKey(creds.keyId) ? "TEST" : "LIVE") : null,
      secretSet: !!creds,
      webhookSecretSet: !!creds?.webhookSecret,
      webhookUrl: "/api/v1/webhooks/razorpay",
    },
  };
}

export async function updateSettings(staffId: string, input: z.infer<typeof settingsSchema>) {
  const { reason, ...changes } = input;
  const before = await billingSettings();
  const diff: Partial<BillingSettings> = {};
  for (const [k, v] of Object.entries(changes)) if (JSON.stringify(v) !== JSON.stringify((before as unknown as Record<string, unknown>)[k])) (diff as Record<string, unknown>)[k] = v;
  if (!Object.keys(diff).length) return before;
  if (diff.reminder_days) diff.reminder_days = [...new Set(diff.reminder_days)].sort((a, b) => b - a);
  await saveBillingSettings(diff, staffId);
  const old = Object.fromEntries(Object.keys(diff).map((k) => [k, (before as unknown as Record<string, unknown>)[k]]));
  await billingAudit(prisma, staffId, diff.enforce !== undefined ? (diff.enforce ? "settings.enforce_on" : "settings.enforce_off") : "settings.update", "settings", null, old, diff, reason);
  if (diff.enforce !== undefined) void syncListingVisibility(new Date(), true).catch(() => console.error("[billing] visibility sync failed"));
  return billingSettings();
}

export const razorpaySchema = z
  .object({ keyId: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]{6,40}$/, "Enter a Razorpay key id (rzp_test_… or rzp_live_…)."), keySecret: z.string().trim().min(10).max(100).optional(), webhookSecret: z.string().trim().min(6).max(100).optional(), reason: z.string().trim().min(5).max(500) })
  .strict();

/** Saves Razorpay keys (secrets encrypted with the vault key). Secrets are never sent back or logged. */
export async function saveRazorpayKeys(staffId: string, input: z.infer<typeof razorpaySchema>) {
  const existing = await prisma.billingSetting.findMany({ where: { key: { in: ["razorpay_key_id", "razorpay_key_secret_enc"] } } });
  if (!input.keySecret && !existing.find((r) => r.key === "razorpay_key_secret_enc")) throw new AdminError("INVALID", "Enter the key secret.");
  const put = (key: string, value: string) => prisma.billingSetting.upsert({ where: { key }, create: { key, value, updatedById: staffId }, update: { value, updatedById: staffId } });
  await put("razorpay_key_id", input.keyId);
  if (input.keySecret) await put("razorpay_key_secret_enc", encryptText(input.keySecret));
  if (input.webhookSecret) await put("razorpay_webhook_secret_enc", encryptText(input.webhookSecret));
  await billingAudit(prisma, staffId, "settings.razorpay_keys", "settings", "razorpay", null, { mode: isTestKey(input.keyId) ? "TEST" : "LIVE", keySecretChanged: !!input.keySecret, webhookSecretChanged: !!input.webhookSecret }, input.reason);
  return getSettings();
}

export async function clearRazorpayKeys(staffId: string, reason: string) {
  await prisma.billingSetting.deleteMany({ where: { key: { in: ["razorpay_key_id", "razorpay_key_secret_enc", "razorpay_webhook_secret_enc"] } } });
  await billingAudit(prisma, staffId, "settings.razorpay_keys_cleared", "settings", "razorpay", null, { source: "ENV" }, reason);
  return getSettings();
}

export { activeVersion };
