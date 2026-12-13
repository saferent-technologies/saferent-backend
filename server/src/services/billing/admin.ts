import { Prisma } from "@prisma/client";
import { z } from "zod";
import { encryptText } from "../../controllers/identityDocs.controller";
import { BOOLEAN_FEATURES, DEFAULT_BILLING_SETTINGS, FAMILIES, GROUP_LABELS, groupOfType, NUMBER_FEATURES, type BillingSettings, type Family, type FeatureMap } from "../../lib/billing/catalog";
import { COUPON_AUDIENCES, COUPON_TYPES, CODE_PATTERN, needsApproval, normalizeCode } from "../../lib/billing/coupons";
import { addDays, addMonths, extendEnd, graceEnd, istDate, startOfIstDay } from "../../lib/billing/dates";
import { isTestKey } from "../../lib/razorpay";
import { PRODUCT_ID_PATTERN } from "../../lib/billing/apple";
import { GOOGLE_BASE_PLAN_PATTERN, GOOGLE_PRODUCT_PATTERN, netRevenue, revenueChannel, rowFor, type Channel } from "../../lib/billing/channels";
import { clearChannelCache } from "./storeProducts";
import { fingerprint } from "../../lib/billing/appleJws";
import { appleRoots } from "./apple";
import { playServiceAccount } from "./google";
import { notify } from "../../lib/notify";
import { prisma } from "../../lib/prisma";
import { billingMe } from "./account";
import { razorpayCreds } from "./gateway";
import { refreshListingVisibility, syncListingVisibility } from "./hooks";
import { billingSettings, saveBillingSettings } from "./settings";
import { versionData } from "./seed";
import { PROPERTY_TYPES } from "../../properties/catalog";
import { activeVersion, num, planWithVersion, versionPeriods, versionTypes } from "./state";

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
  // Revenue by channel this month: Web, Android Play, Android Razorpay (choice screen), iOS.
  const paidThis = await prisma.billingOrder.findMany({ where: { status: "PAID", paidAt: { gte: thisMonth } }, select: { channel: true, gateway: true, totalPaise: true, gstPaise: true, payments: { select: { feePaise: true } } } });
  const byChannel = Object.fromEntries((["WEB", "ANDROID_PLAY", "ANDROID_RAZORPAY", "IOS"] as const).map((k) => [k, { orders: 0, paidPaise: 0, feePaise: 0, gstPaise: 0, netPaise: 0 }]));
  for (const o of paidThis) {
    const b = byChannel[revenueChannel(o.channel, o.gateway)]!;
    const fee = o.payments.reduce((n, p) => n + num(p.feePaise), 0);
    b.orders++;
    b.paidPaise += num(o.totalPaise);
    b.feePaise += fee;
    b.gstPaise += num(o.gstPaise);
    b.netPaise += netRevenue(num(o.totalPaise), fee, num(o.gstPaise));
  }
  const [storeFees, appleThis] = await Promise.all([
    prisma.billingPayment.aggregate({ where: { status: { not: "FAILED" }, capturedAt: { gte: thisMonth } }, _sum: { feePaise: true } }),
    prisma.billingPayment.aggregate({ where: { source: "APPLE", status: { not: "FAILED" }, capturedAt: { gte: thisMonth } }, _sum: { amountPaise: true }, _count: { _all: true } }),
  ]);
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
      /** App Store sales this month and store commission (Apple fee %) recorded as a fee. */
      appleThisMonthPaise: num(appleThis._sum.amountPaise),
      appleThisMonthOrders: appleThis._count._all,
      storeFeesThisMonthPaise: num(storeFees._sum.feePaise),
    },
    /** This month: paid, store / service fee, GST, net (= paid minus fee minus GST) per channel. */
    revenueByChannel: byChannel,
    plans: [...byPlan.values()],
    renewals: { next7Days: renew7, next30Days: renew30, inGrace: grace, expiredLast30Days: expired30 },
    attention: { failedPayments24h: failed24, pendingRefunds, webhookFailures24h: webhookFailed },
    freeSlotsInUse: freeInUse,
  };
}

/**
 * Monthly Google report: Play Billing purchases, and Razorpay payments picked on Google's choice screen
 * (reported as external transactions; Google invoices its service fee, 4 points lower than Play).
 */
export async function googleReport(month: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new AdminError("INVALID", "Month must look like 2026-12.");
  const from = startOfIstDay(`${m[1]}-${m[2]}-01`);
  const next = Number(m[2]) === 12 ? `${Number(m[1]) + 1}-01-01` : `${m[1]}-${String(Number(m[2]) + 1).padStart(2, "0")}-01`;
  const to = startOfIstDay(next);
  const s = await billingSettings();
  const orders = await prisma.billingOrder.findMany({
    where: { status: "PAID", paidAt: { gte: from, lt: to }, OR: [{ gateway: "GOOGLE_PLAY" }, { externalTransactionToken: { not: null } }] },
    select: { gateway: true, totalPaise: true, taxablePaise: true, gstPaise: true, externalReportedAt: true, payments: { select: { feePaise: true, refundedPaise: true } } },
  });
  const play = orders.filter((o) => o.gateway === "GOOGLE_PLAY");
  const alt = orders.filter((o) => o.gateway !== "GOOGLE_PLAY");
  const sum = (rows: typeof orders, f: (o: (typeof orders)[number]) => number) => rows.reduce((n, o) => n + f(o), 0);
  const fee = (o: (typeof orders)[number]) => o.payments.reduce((n, p) => n + num(p.feePaise), 0);
  const refundsReported = await prisma.billingRefund.count({ where: { externalReportedAt: { gte: from, lt: to } } });
  const refundsWaiting = await prisma.billingRefund.count({ where: { status: "PROCESSED", externalReportedAt: null, payment: { order: { externalTransactionToken: { not: null } } } } });
  return {
    month,
    playFeePercent: s.google_fee_percent,
    alternativeFeePercent: Math.max(0, s.google_fee_percent - 4),
    play: { orders: play.length, paidPaise: sum(play, (o) => num(o.totalPaise)), feePaise: sum(play, fee), gstPaise: sum(play, (o) => num(o.gstPaise)) },
    userChoice: {
      orders: alt.length,
      paidPaise: sum(alt, (o) => num(o.totalPaise)),
      preTaxPaise: sum(alt, (o) => num(o.taxablePaise)),
      serviceFeePaise: sum(alt, fee),
      reported: alt.filter((o) => o.externalReportedAt).length,
      waitingToReport: alt.filter((o) => !o.externalReportedAt).length,
      refundsReported,
      refundsWaiting,
    },
  };
}

// ───── Plans and add-ons ─────

export async function listPlans() {
  const plans = await prisma.billingPlan.findMany({ orderBy: [{ family: "asc" }, { sortOrder: "asc" }], include: { versions: { orderBy: { version: "desc" } } } });
  const counts = await prisma.billingSubscription.groupBy({ by: ["planVersionId"], where: { status: { in: ["ACTIVE", "GRACE"] } }, _count: { _all: true } });
  const addons = await prisma.billingAddon.findMany({ orderBy: { code: "asc" } });
  const store = await prisma.planPeriodStoreProduct.findMany();
  const priceRows = await prisma.planPeriodPrice.findMany();
  const s = await billingSettings();
  const now = new Date();
  return {
    appleProductPrefix: s.apple_product_prefix,
    gstPercent: s.gst_percent,
    plans: plans.map((p) => {
      const current = p.versions.find((v) => v.effectiveFrom <= now) ?? null;
      const upcoming = p.versions.find((v) => v.effectiveFrom > now) ?? null;
      const shape = (v: (typeof p.versions)[number]) => ({ id: v.id, version: v.version, unitLimit: v.unitLimit, propertyTypes: versionTypes(v), features: v.features, periods: versionPeriods(v), effectiveFrom: v.effectiveFrom, createdAt: v.createdAt, subscribers: counts.find((c) => c.planVersionId === v.id)?._count._all ?? 0 });
      const subscribers = p.versions.reduce((n, v) => n + (counts.find((c) => c.planVersionId === v.id)?._count._all ?? 0), 0);
      // Per period and channel: price in force (null = same as web), on / off, upcoming change, store ids.
      const periods = current ? versionPeriods(current) : [];
      const channels = periods.map((per) => {
        const one = (ch: Channel) => {
          const row = rowFor(priceRows, p.code, per.months, ch, now);
          const next = priceRows.filter((r) => r.planCode === p.code && r.periodMonths === per.months && r.channel === ch && r.effectiveFrom > now).sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime())[0];
          return { pricePaise: row?.pricePaise ?? null, active: row ? row.active : true, savePercent: row?.savePercent ?? null, upcoming: next ? { pricePaise: next.pricePaise, active: next.active, effectiveFrom: next.effectiveFrom } : null };
        };
        const g = store.find((x) => x.planCode === p.code && x.periodMonths === per.months && x.platform === "GOOGLE");
        const a = store.find((x) => x.planCode === p.code && x.periodMonths === per.months && x.platform === "APPLE");
        return {
          months: per.months,
          webPricePaise: per.pricePaise,
          web: one("WEB"),
          android: { ...one("ANDROID"), productId: g?.productId ?? null, basePlanId: g?.basePlanId ?? null, storeActive: g?.active ?? false },
          ios: { ...one("IOS"), productId: a?.productId ?? null, storeActive: a?.active ?? false },
        };
      });
      return { code: p.code, name: p.name, family: p.family, description: p.description, isActive: p.isActive, sortOrder: p.sortOrder, subscribers, channels, current: current ? shape(current) : null, upcoming: upcoming ? shape(upcoming) : null, versions: p.versions.map(shape) };
    }),
    addons: addons.map((a) => ({ code: a.code, name: a.name, pricePaise: num(a.pricePaise), isActive: a.isActive, meta: a.meta })),
    featureKeys: { boolean: BOOLEAN_FEATURES, number: NUMBER_FEATURES },
    groups: FAMILIES.map((g) => ({ key: g, label: GROUP_LABELS[g] })),
    propertyTypes: PROPERTY_TYPES.map((t) => ({ key: t.key, label: t.label, group: groupOfType(t.category, t.structure) })),
  };
}

const planFields = {
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).nullable(),
  isActive: z.boolean(),
  /** Bigger plans get a higher number (moving up is an upgrade). */
  sortOrder: z.number().int().min(0).max(100),
  unitLimit: z.number().int().min(1).max(100_000).nullable(),
  /** Types this plan covers; null / empty = every type of its group. */
  propertyTypes: z.array(z.string().trim().min(2).max(40)).max(40).nullable(),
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

function cleanTypes(family: Family, types: string[] | null): string[] | null {
  if (!types?.length) return null;
  const known = new Map(PROPERTY_TYPES.map((t) => [t.key, groupOfType(t.category, t.structure)]));
  const list = [...new Set(types)];
  for (const k of list) {
    if (!known.has(k)) throw new AdminError("INVALID", `Unknown property type ${k}.`);
    if (family !== "ALL" && known.get(k) !== family) throw new AdminError("INVALID", `${k} isn't a ${GROUP_LABELS[family].toLowerCase()} type.`);
  }
  // Every type of the group chosen = all of them (stays correct when new types are added).
  const all = PROPERTY_TYPES.filter((t) => family === "ALL" || groupOfType(t.category, t.structure) === family).map((t) => t.key);
  return all.every((k) => list.includes(k)) ? null : list.sort();
}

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
  const types = cleanTypes(input.family, input.propertyTypes);
  return prisma.$transaction(async (tx) => {
    const plan = await tx.billingPlan.create({ data: { code: input.code, name: input.name, family: input.family, description: input.description, isActive: input.isActive, sortOrder: input.sortOrder } });
    await tx.billingPlanVersion.create({ data: versionData(plan.id, 1, input.unitLimit, features, periods, new Date(), staffId, types) });
    await billingAudit(tx, staffId, "plan.create", "plan", input.code, null, { family: input.family, name: input.name, unitLimit: input.unitLimit, propertyTypes: types, features, periods, isActive: input.isActive }, input.reason);
    return { code: input.code, version: 1 };
  });
}

/** Saves a plan. Price / feature / limit changes create a new version; name / order / shown change in place. */
export async function savePlan(staffId: string, code: string, input: z.infer<typeof planEditSchema>) {
  const plan = await prisma.billingPlan.findUnique({ where: { code }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } });
  if (!plan) throw new AdminError("NOT_FOUND", "Plan not found.");
  const { features, periods } = cleanPlan(input);
  const types = cleanTypes(plan.family as Family, input.propertyTypes);
  const last = plan.versions[0];
  const pricing = { unitLimit: input.unitLimit, propertyTypes: types, features, periods };
  const before = last ? { unitLimit: last.unitLimit, propertyTypes: versionTypes(last), features: last.features, periods: versionPeriods(last) } : null;
  const changed = !last || last.pricingModel !== "FLAT" || JSON.stringify(jsonSafe(before)) !== JSON.stringify(jsonSafe(pricing));
  return prisma.$transaction(async (tx) => {
    await tx.billingPlan.update({ where: { id: plan.id }, data: { name: input.name, description: input.description, isActive: input.isActive, sortOrder: input.sortOrder } });
    let version = last?.version ?? 0;
    if (changed) {
      version += 1;
      await tx.billingPlanVersion.create({ data: versionData(plan.id, version, input.unitLimit, features, periods, input.effectiveFrom ?? new Date(), staffId, types) });
    }
    await billingAudit(tx, staffId, changed ? "plan.new_version" : "plan.update", "plan", code, { name: plan.name, isActive: plan.isActive, sortOrder: plan.sortOrder, ...before }, { name: input.name, isActive: input.isActive, sortOrder: input.sortOrder, ...(changed ? { version, ...pricing } : {}) }, input.reason);
    return { code, version, newVersion: changed };
  });
}

const channelPrice = z.object({ pricePaise: z.number().int().min(0).max(100_000_000).nullable(), active: z.boolean(), savePercent: z.number().int().min(0).max(90).nullable().optional() }).strict();
export const channelsSchema = z
  .object({
    periods: z
      .array(
        z
          .object({
            months: z.number().int().min(1).max(60),
            web: z.object({ active: z.boolean() }).strict(),
            android: channelPrice.extend({ productId: z.string().trim().regex(GOOGLE_PRODUCT_PATTERN, "Play product id: lower case letters, numbers, . or _").nullable(), basePlanId: z.string().trim().regex(GOOGLE_BASE_PLAN_PATTERN, "Base plan id: lower case letters, numbers and -").nullable(), storeActive: z.boolean() }).strict(),
            ios: channelPrice.extend({ productId: z.string().trim().regex(PRODUCT_ID_PATTERN, "App Store product id: letters, numbers, . or _").nullable(), storeActive: z.boolean() }).strict(),
          })
          .strict(),
      )
      .max(10),
    /** When the new prices start (default now). Existing buyers keep what they paid. */
    effectiveFrom: z.coerce.date().optional(),
    reason: z.string().trim().min(5).max(500),
  })
  .strict();

/**
 * Billing > Plans > Channels: per period the Web on / off, Android and iOS prices (null = same as web),
 * on / off per channel, Play product + base plan id and App Store product id. Audited.
 */
export async function saveChannels(staffId: string, code: string, input: z.infer<typeof channelsSchema>) {
  const plan = await prisma.billingPlan.findUnique({ where: { code } });
  if (!plan) throw new AdminError("NOT_FOUND", "Plan not found.");
  const when = input.effectiveFrom ?? new Date();
  const g = input.periods.filter((x) => x.android.productId && x.android.basePlanId).map((x) => `${x.android.productId}/${x.android.basePlanId}`);
  const a = input.periods.map((x) => x.ios.productId).filter((x): x is string => !!x);
  if (new Set(g).size !== g.length) throw new AdminError("INVALID", "Each Play base plan can be used for one period only.");
  if (new Set(a).size !== a.length) throw new AdminError("INVALID", "Each App Store product id can be used once.");
  for (const x of input.periods) if (!!x.android.productId !== !!x.android.basePlanId) throw new AdminError("INVALID", "Give both the Play product id and the base plan id, or neither.");
  const others = await prisma.planPeriodStoreProduct.findMany({ where: { NOT: { planCode: code } } });
  for (const x of input.periods) {
    if (x.android.productId && others.some((o) => o.platform === "GOOGLE" && o.productId === x.android.productId && o.basePlanId === x.android.basePlanId)) throw new AdminError("CONFLICT", `${x.android.productId} ${x.android.basePlanId} is already used by another plan.`);
    if (x.ios.productId && others.some((o) => o.platform === "APPLE" && o.productId === x.ios.productId)) throw new AdminError("CONFLICT", `${x.ios.productId} is already used by another plan.`);
  }
  const before = { prices: await prisma.planPeriodPrice.findMany({ where: { planCode: code } }), store: await prisma.planPeriodStoreProduct.findMany({ where: { planCode: code } }) };
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    for (const x of input.periods) {
      for (const [ch, v] of [["WEB", { pricePaise: null, active: x.web.active, savePercent: null }], ["ANDROID", x.android], ["IOS", x.ios]] as const) {
        const current = rowFor(before.prices, code, x.months, ch, now);
        const same = (current?.pricePaise ?? null) === (v.pricePaise ?? null) && (current ? current.active : true) === v.active && (current?.savePercent ?? null) === (v.savePercent ?? null);
        if (same) continue;
        // "Same as web" and on: no row needed from now on.
        // "Same as web" and on (or web switched back on): drop the rows; orders keep their frozen prices.
        if (v.pricePaise == null && v.active) {
          await tx.planPeriodPrice.deleteMany({ where: { planCode: code, periodMonths: x.months, channel: ch } });
          continue;
        }
        const price = v.pricePaise ?? (await webPrice(tx, plan.id, x.months)) ?? 0;
        await tx.planPeriodPrice.upsert({
          where: { planCode_periodMonths_channel_effectiveFrom: { planCode: code, periodMonths: x.months, channel: ch, effectiveFrom: when } },
          create: { planCode: code, periodMonths: x.months, channel: ch, pricePaise: price, savePercent: v.savePercent ?? null, active: v.active, effectiveFrom: when, createdById: staffId },
          update: { pricePaise: price, savePercent: v.savePercent ?? null, active: v.active, createdById: staffId },
        });
      }
      for (const [platform, id, base, on] of [["GOOGLE", x.android.productId, x.android.basePlanId ?? "", x.android.storeActive], ["APPLE", x.ios.productId, "", x.ios.storeActive]] as const) {
        const where = { planCode_periodMonths_platform: { planCode: code, periodMonths: x.months, platform } };
        if (!id) await tx.planPeriodStoreProduct.deleteMany({ where: { planCode: code, periodMonths: x.months, platform } });
        else await tx.planPeriodStoreProduct.upsert({ where, create: { planCode: code, periodMonths: x.months, platform, productId: id, basePlanId: base, active: on }, update: { productId: id, basePlanId: base, active: on } });
      }
    }
    await billingAudit(tx, staffId, "plan.channels", "plan", code, { prices: before.prices.length, store: before.store.map((b) => ({ platform: b.platform, months: b.periodMonths, productId: b.productId, basePlanId: b.basePlanId, active: b.active })) }, { periods: input.periods, effectiveFrom: when }, input.reason);
  });
  clearChannelCache();
}

async function webPrice(tx: Prisma.TransactionClient, planId: string, months: number): Promise<number | null> {
  const v = await tx.billingPlanVersion.findFirst({ where: { planId, effectiveFrom: { lte: new Date() } }, orderBy: { version: "desc" } });
  return v ? (versionPeriods(v).find((p) => p.months === months)?.pricePaise ?? null) : null;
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
      .object({ roles: z.array(z.string()).optional(), propertyKinds: z.array(z.enum(["RESIDENTIAL", "PG", "COMMERCIAL", "LAND"])).optional(), cities: z.array(z.string().trim().max(60)).max(20).optional(), joinedWithinDays: z.number().int().min(1).optional(), expiredMoreThanDays: z.number().int().min(1).optional(), neverPaid: z.boolean().optional() })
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
  const { imageKey, imageMime: _mime, ...rest } = c;
  void _mime;
  return { ...rest, imageUrl: imageKey ? couponImageUrl(c.id) : null, maxDiscountPaise: c.maxDiscountPaise == null ? null : num(c.maxDiscountPaise), flatOffPaise: c.flatOffPaise == null ? null : num(c.flatOffPaise), minAmountPaise: num(c.minAmountPaise) };
}

/** Tells Super Admins and Finance Admins that a coupon waits for approval. */
async function notifyApprovers(code: string, creatorId: string) {
  const roles = ["SUPER_ADMIN", "FINANCE_ADMIN"] as const;
  const users = await prisma.user.findMany({ where: { accountStatus: "ACTIVE", id: { not: creatorId }, OR: [{ role: { in: [...roles] } }, { extraRoles: { some: { role: { in: [...roles] } } } }] }, select: { id: true }, take: 50 });
  for (const u of users) await notify(u.id, "Coupon waiting for approval", `${code} needs your approval before landlords can use it.`, "/admin/billing?tab=coupons", undefined, { type: "COUPON_APPROVAL" });
}

/**
 * Approval: big coupons need billing.coupons.approve by someone other than the creator. Super Admin is
 * the final approver: their own big coupons go live at once (recorded as approved by them), and they
 * can approve anyone's coupon.
 */
export async function createCoupon(staffId: string, input: CouponInput, superAdmin = false) {
  validateCoupon(input);
  const s = await billingSettings();
  const code = normalizeCode(input.code);
  if (await prisma.billingCoupon.findUnique({ where: { code } })) throw new AdminError("CONFLICT", "A coupon with this code already exists.");
  const big = needsApproval({ type: input.type, percentOff: input.percentOff ?? null, maxDiscountPaise: input.maxDiscountPaise ?? null, flatOffPaise: input.flatOffPaise ?? null }, s.approval_limit_paise);
  const selfApproved = big && superAdmin && !input.saveAsDraft;
  const status = input.saveAsDraft ? "DRAFT" : big && !superAdmin ? "PENDING_APPROVAL" : "ACTIVE";
  return prisma.$transaction(async (tx) => {
    const c = await tx.billingCoupon.create({ data: { ...couponData(input), code, status, createdById: staffId, ...(selfApproved ? { approvedById: staffId, approvedAt: new Date() } : {}) } });
    await billingAudit(tx, staffId, "coupon.create", "coupon", c.id, null, presentCoupon(c));
    return presentCoupon(c);
  }).then(async (c) => {
    if (c.status === "PENDING_APPROVAL") await notifyApprovers(c.code, staffId);
    return c;
  });
}

/** Edit: DRAFT / PENDING / PAUSED may change everything; ACTIVE only title, description, end date and limits. */
export async function updateCoupon(staffId: string, id: string, input: CouponInput, superAdmin = false) {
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
    if (c.status !== "PAUSED") status = input.saveAsDraft ? "DRAFT" : big && !superAdmin ? "PENDING_APPROVAL" : "ACTIVE";
    else if (big && !superAdmin) status = "PENDING_APPROVAL";
    data.status = status;
    // Changed terms need a fresh approval (Super Admin approves by saving).
    if (status === "PENDING_APPROVAL") data.approvedById = null;
    if (big && superAdmin && status !== "DRAFT") Object.assign(data, { approvedById: staffId, approvedAt: new Date() });
  }
  return prisma.$transaction(async (tx) => {
    const u = await tx.billingCoupon.update({ where: { id }, data });
    await billingAudit(tx, staffId, "coupon.update", "coupon", id, presentCoupon(c), presentCoupon(u));
    return presentCoupon(u);
  }).then(async (u) => {
    if (u.status === "PENDING_APPROVAL" && c.status !== "PENDING_APPROVAL") await notifyApprovers(u.code, staffId);
    return u;
  });
}

export async function approveCoupon(staffId: string, id: string, reason: string | null, superAdmin = false) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  if (c.status !== "PENDING_APPROVAL") throw new AdminError("STATE", "This coupon isn't waiting for approval.");
  if (c.createdById === staffId && !superAdmin) throw new AdminError("SELF_APPROVAL", "Someone else must approve a coupon you created.");
  if (c.validTo < new Date()) throw new AdminError("STATE", "This coupon has ended. Change its end date first.");
  await prisma.$transaction(async (tx) => {
    await tx.billingCoupon.update({ where: { id }, data: { status: "ACTIVE", approvedById: staffId, approvedAt: new Date() } });
    await billingAudit(tx, staffId, c.createdById === staffId ? "coupon.approve_own" : "coupon.approve", "coupon", id, { status: c.status }, { status: "ACTIVE" }, reason);
  });
  void notifyAssigned(id).catch(() => undefined);
  if (c.createdById !== staffId) await notify(c.createdById, "Coupon approved", `${c.code} is approved and active now.`, "/admin/billing?tab=coupons", undefined, { type: "COUPON_APPROVED" });
}

/** Send a waiting coupon back to its creator as a draft, with a reason. */
export async function rejectCoupon(staffId: string, id: string, reason: string) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  if (c.status !== "PENDING_APPROVAL") throw new AdminError("STATE", "This coupon isn't waiting for approval.");
  await prisma.$transaction(async (tx) => {
    await tx.billingCoupon.update({ where: { id }, data: { status: "DRAFT", approvedById: null, approvedAt: null } });
    await billingAudit(tx, staffId, "coupon.reject", "coupon", id, { status: c.status }, { status: "DRAFT" }, reason);
  });
  if (c.createdById !== staffId) await notify(c.createdById, "Coupon not approved", `${c.code} was sent back: ${reason}`, "/admin/billing?tab=coupons", undefined, { type: "COUPON_REJECTED" });
}

export async function setCouponStatus(staffId: string, id: string, to: "ACTIVE" | "PAUSED" | "ARCHIVED", reason: string | null, superAdmin: boolean) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  const allowed: Record<string, string[]> = { ACTIVE: ["PAUSED", "DRAFT"], PAUSED: ["ACTIVE"], ARCHIVED: ["DRAFT", "PAUSED", "ACTIVE", "EXPIRED", "PENDING_APPROVAL"] };
  if (!allowed[to]!.includes(c.status)) throw new AdminError("STATE", `A ${c.status.toLowerCase().replace("_", " ")} coupon can't be moved to ${to.toLowerCase()}.`);
  if (to === "ACTIVE" && c.validTo < new Date()) throw new AdminError("STATE", "This coupon has ended. Change its end date first.");
  if (to === "ACTIVE" && c.status === "DRAFT") {
    const s = await billingSettings();
    const big = needsApproval({ type: c.type as never, percentOff: c.percentOff, maxDiscountPaise: c.maxDiscountPaise == null ? null : num(c.maxDiscountPaise), flatOffPaise: c.flatOffPaise == null ? null : num(c.flatOffPaise) }, s.approval_limit_paise);
    if (big && !c.approvedById && !superAdmin) {
      await prisma.$transaction(async (tx) => {
        await tx.billingCoupon.update({ where: { id }, data: { status: "PENDING_APPROVAL" } });
        await billingAudit(tx, staffId, "coupon.submit", "coupon", id, { status: c.status }, { status: "PENDING_APPROVAL" }, reason);
      });
      await notifyApprovers(c.code, staffId);
      return "PENDING_APPROVAL";
    }
  }
  const approveNow = to === "ACTIVE" && c.status === "DRAFT" && superAdmin && !c.approvedById;
  await prisma.$transaction(async (tx) => {
    await tx.billingCoupon.update({ where: { id }, data: { status: to, ...(approveNow ? { approvedById: staffId, approvedAt: new Date() } : {}) } });
    await billingAudit(tx, staffId, `coupon.${to.toLowerCase()}`, "coupon", id, { status: c.status }, { status: to }, reason);
  });
  if (to === "ACTIVE") void notifyAssigned(id).catch(() => undefined);
  return to;
}

/** Coupon detail: who used it, when and on what; who it was given to. */
export async function couponDetail(id: string) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  const [redemptions, assignments, assignedCount, people] = await Promise.all([
    prisma.billingCouponRedemption.findMany({ where: { couponId: id }, orderBy: { createdAt: "desc" }, take: 500 }),
    prisma.billingCouponAssignment.findMany({ where: { couponId: id }, orderBy: { createdAt: "desc" }, take: 500 }),
    prisma.billingCouponAssignment.count({ where: { couponId: id } }),
    prisma.user.findMany({ where: { id: { in: [c.createdById, ...(c.approvedById ? [c.approvedById] : [])] } }, select: { id: true, fullName: true } }),
  ]);
  const orderIds = redemptions.map((r) => r.orderId).filter((x): x is string => !!x);
  const [users, orders] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set([...redemptions.map((r) => r.userId), ...assignments.map((a) => a.userId)])] } }, select: { id: true, fullName: true, phoneNumber: true } }),
    prisma.billingOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, purpose: true, items: true, totalPaise: true, subtotalPaise: true, status: true, paidAt: true } }),
  ]);
  const invoices = await prisma.billingInvoice.findMany({ where: { orderId: { in: orderIds } }, select: { id: true, orderId: true, number: true } });
  const userOf = (uid: string) => users.find((u) => u.id === uid) ?? { id: uid, fullName: "Unknown", phoneNumber: null };
  const usedBy = new Set(redemptions.filter((r) => r.status === "REDEEMED").map((r) => r.userId));
  const redeemed = redemptions.filter((r) => r.status === "REDEEMED");
  return {
    coupon: presentCoupon(c),
    createdBy: people.find((p) => p.id === c.createdById)?.fullName ?? null,
    approvedBy: c.approvedById ? (people.find((p) => p.id === c.approvedById)?.fullName ?? null) : null,
    assigned: assignedCount,
    usedCount: redeemed.length,
    totalDiscountPaise: redeemed.reduce((a, r) => a + num(r.discountPaise), 0),
    /** REDEEMED = used; RESERVED = in a checkout right now; RELEASED = checkout not finished (not counted). */
    redemptions: redemptions.map((r) => {
      const o = r.orderId ? orders.find((x) => x.id === r.orderId) : null;
      const items = (o?.items ?? {}) as { planName?: string; addonName?: string; periodMonths?: number; quantity?: number };
      return {
        id: r.id,
        status: r.status,
        discountPaise: num(r.discountPaise),
        createdAt: r.createdAt,
        usedAt: r.status === "REDEEMED" ? (o?.paidAt ?? r.updatedAt) : null,
        user: userOf(r.userId),
        order: o
          ? {
              id: o.id,
              purpose: o.purpose,
              title: items.planName ? `${items.planName}${items.periodMonths ? `, ${items.periodMonths === 1 ? "1 month" : `${items.periodMonths} months`}` : ""}` : items.addonName ? `${items.addonName} x ${items.quantity ?? 1}` : o.purpose,
              pricePaise: num(o.subtotalPaise),
              paidPaise: num(o.totalPaise),
              status: o.status,
              invoice: invoices.find((i) => i.orderId === o.id) ?? null,
            }
          : null,
        /** No order: a free plan / free add-on / extra days coupon redeemed directly. */
        redeemedWithoutPayment: !r.orderId,
      };
    }),
    assignments: assignments.map((a) => ({ user: userOf(a.userId), givenAt: a.createdAt, notifiedAt: a.notifiedAt, used: usedBy.has(a.userId) })),
  };
}

/** "+91 98765 43210", "9876543210", "919876543210" → "+919876543210" (Indian numbers; others need their "+code"). */
export function normalizePhone(raw: string): string | null {
  const t = raw.trim();
  const digits = t.replace(/\D/g, "");
  if (t.startsWith("+")) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `+91${digits.slice(1)}`;
  return null;
}

export const couponImageUrl = (id: string) => `/api/v1/files/coupons/${id}`;

export const assignSchema = z
  .object({
    phones: z.array(z.string().trim().max(20)).max(5000).default([]),
    userIds: z.array(z.string().uuid()).max(5000).default([]),
    /** Every active landlord. */
    all: z.boolean().default(false),
  })
  .strict();

const landlordWhere = { accountStatus: "ACTIVE" as const, deletedAt: null, OR: [{ role: "LANDLORD" as const }, { extraRoles: { some: { role: "LANDLORD" as const } } }] };

/**
 * ASSIGNED coupons: give to landlords chosen by phone, from the list, or all landlords. They get an
 * "offer for you" notification (with the coupon picture) once the coupon is active.
 */
export async function assignCoupon(staffId: string, id: string, input: z.infer<typeof assignSchema>) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  if (c.audience !== "ASSIGNED") throw new AdminError("STATE", "Only coupons for chosen landlords can be assigned.");
  if (c.status === "EXPIRED" || c.status === "ARCHIVED") throw new AdminError("STATE", "This coupon has ended.");
  let users: Array<{ id: string; phoneNumber: string | null }>;
  let invalid = 0;
  let notFound = 0;
  if (input.all) {
    users = await prisma.user.findMany({ where: landlordWhere, select: { id: true, phoneNumber: true } });
  } else {
    const phones = new Set<string>();
    for (const raw of input.phones) {
      const p = normalizePhone(raw);
      if (p) phones.add(p);
      else invalid++;
    }
    const byPhone = phones.size ? await prisma.user.findMany({ where: { ...landlordWhere, phoneNumber: { in: [...phones] } }, select: { id: true, phoneNumber: true } }) : [];
    notFound = phones.size - byPhone.length;
    const byId = input.userIds.length ? await prisma.user.findMany({ where: { ...landlordWhere, id: { in: input.userIds } }, select: { id: true, phoneNumber: true } }) : [];
    users = [...new Map([...byPhone, ...byId].map((u) => [u.id, u])).values()];
  }
  if (!users.length) throw new AdminError("INVALID", invalid || notFound ? "None of these numbers belong to a SafeRent landlord." : "Choose at least one landlord.");
  const before = await prisma.billingCouponAssignment.count({ where: { couponId: id } });
  for (let i = 0; i < users.length; i += 1000) {
    await prisma.billingCouponAssignment.createMany({ data: users.slice(i, i + 1000).map((u) => ({ couponId: id, userId: u.id })), skipDuplicates: true });
  }
  const added = (await prisma.billingCouponAssignment.count({ where: { couponId: id } })) - before;
  await billingAudit(prisma, staffId, input.all ? "coupon.assign_all" : "coupon.assign", "coupon", id, null, { added, chosen: users.length });
  // Notifications in the background (all landlords can be many).
  if (c.status === "ACTIVE") void notifyAssigned(id).catch(() => console.error("[billing] coupon notifications failed", { couponId: id }));
  return { assigned: users.length, added, alreadyHad: users.length - added, notFound, invalid };
}

/** "Offer for you" to assigned landlords not told yet (after assigning, or when the coupon becomes active). */
export async function notifyAssigned(couponId: string): Promise<number> {
  const c = await prisma.billingCoupon.findUnique({ where: { id: couponId } });
  if (!c || c.status !== "ACTIVE" || c.audience !== "ASSIGNED") return 0;
  const pending = await prisma.billingCouponAssignment.findMany({ where: { couponId, notifiedAt: null }, select: { userId: true } });
  const image = c.imageKey ? couponImageUrl(c.id) : null;
  const body = `${c.title}. Use code ${c.code} when you buy or renew a plan${c.validTo ? ` (valid till ${c.validTo.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })})` : ""}.`;
  for (const a of pending) {
    // With a picture the app builds the notification itself (it loads the protected image), like announcements.
    await notify(a.userId, "An offer for you", body, "/billing", undefined, { type: "OFFER_FOR_YOU", couponId: c.id, code: c.code }, image ? { dataOnly: true, imageUrl: image } : undefined);
    await prisma.billingCouponAssignment.update({ where: { couponId_userId: { couponId, userId: a.userId } }, data: { notifiedAt: new Date() } });
  }
  if (pending.length) console.info("[billing] coupon offers sent", { couponId, count: pending.length });
  return pending.length;
}

/**
 * Delete a coupon that was never used (no checkout, no redemption). A used coupon stays for the
 * records: archive it instead. Returns the picture file to remove.
 */
export async function deleteCoupon(staffId: string, id: string, reason: string): Promise<string | null> {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  const [redemptions, orders] = await Promise.all([prisma.billingCouponRedemption.count({ where: { couponId: id } }), prisma.billingOrder.count({ where: { couponId: id } })]);
  if (redemptions || orders || c.redemptionsCount) throw new AdminError("STATE", "This coupon was already used, so it's kept for the records. Archive it instead.");
  await prisma.$transaction(async (tx) => {
    await tx.billingCouponAssignment.deleteMany({ where: { couponId: id } });
    await tx.billingCoupon.delete({ where: { id } });
    await billingAudit(tx, staffId, "coupon.delete", "coupon", id, presentCoupon(c), null, reason);
  });
  return c.imageKey;
}

export async function setCouponImage(staffId: string, id: string, file: { key: string; mime: string } | null) {
  const c = await prisma.billingCoupon.findUnique({ where: { id } });
  if (!c) throw new AdminError("NOT_FOUND", "Coupon not found.");
  await prisma.billingCoupon.update({ where: { id }, data: { imageKey: file?.key ?? null, imageMime: file?.mime ?? null } });
  await billingAudit(prisma, staffId, file ? "coupon.image_set" : "coupon.image_removed", "coupon", id, null, null);
  return c.imageKey; // old file to remove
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
export async function findLandlords(q: string, take = 20) {
  const term = q.trim();
  const users = await prisma.user.findMany({
    where: { AND: [{ OR: [{ role: "LANDLORD" }, { extraRoles: { some: { role: "LANDLORD" } } }] }, { deletedAt: null }, term ? { OR: [{ fullName: { contains: term } }, { phoneNumber: { contains: term } }, { email: { contains: term } }] } : {}] },
    select: { id: true, fullName: true, phoneNumber: true, city: true },
    orderBy: { fullName: "asc" },
    take,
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
    // Cancel now = ended: features off and plan allowances (reports included, free boosts) to 0.
    if (input.immediate) await tx.billingAddonBalance.updateMany({ where: { source: "PLAN", sourceRef: sub.id }, data: { quantity: 0 } });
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

const SMS_T = z.string().trim().regex(/^[A-Za-z0-9]{6,40}$/, "Enter the MSG91 flow template id.").or(z.literal(""));
const WA_T = z.string().trim().regex(/^[a-z0-9_]{1,512}$/, "Use the WhatsApp template name (lower case, numbers and _).").or(z.literal(""));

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
    apple_bundle_id: z.string().trim().regex(/^[A-Za-z0-9.-]{3,155}$/, "Enter the iOS bundle id."),
    apple_environments: z.array(z.enum(["Production", "Sandbox"])).min(1).max(2),
    apple_fee_percent: z.number().min(0).max(50),
    apple_product_prefix: z.string().trim().regex(/^[A-Za-z0-9._-]{3,100}$/),
    google_package_name: z.string().trim().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, "Enter the Android package name."),
    google_fee_percent: z.number().min(0).max(30),
    android_price_uplift_percent: z.number().min(0).max(100),
    ios_price_uplift_percent: z.number().min(0).max(100),
    google_rtdn_audience: z.string().trim().max(300).refine((v) => v === "" || /^https:\/\//.test(v), "Use the https address of the RTDN endpoint."),
    google_rtdn_email: z.string().trim().max(254).refine((v) => v === "" || z.email().safeParse(v).success, "Enter the push service account email."),
    reminder_channels: z.object({ sms: z.boolean(), whatsapp: z.boolean(), email: z.boolean() }).strict(),
    sms_templates: z.object({ PLAN_RENEW_REMINDER: SMS_T, PLAN_GRACE: SMS_T, PLAN_EXPIRED: SMS_T, FREE_ENDING: SMS_T }).partial().strict(),
    whatsapp_templates: z.object({ PLAN_RENEW_REMINDER: WA_T, PLAN_GRACE: WA_T, PLAN_EXPIRED: WA_T, FREE_ENDING: WA_T }).partial().strict(),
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
  const appleRows = await prisma.billingSetting.findMany({ where: { key: { in: ["apple_issuer_id", "apple_key_id", "apple_private_key_enc"] } } });
  const appleVal = (k: string) => (appleRows.find((r) => r.key === k)?.value as string | undefined) ?? null;
  const rootsInstalled = appleRoots();
  const sa = await playServiceAccount();
  return {
    google: {
      serviceAccount: sa ? { email: sa.client_email, source: (await prisma.billingSetting.findUnique({ where: { key: "google_service_account_enc" } })) ? "PORTAL" : "ENV" } : null,
      rtdnUrl: "/api/v1/billing/google/rtdn",
    },
    apple: {
      issuerId: appleVal("apple_issuer_id"),
      keyId: appleVal("apple_key_id"),
      privateKeySet: !!appleVal("apple_private_key_enc"),
      rootCertificates: rootsInstalled.map((c) => ({ subject: c.subject.replace(/\n/g, ", "), validTo: c.validTo, fingerprint: fingerprint(c) })),
      notificationsUrl: "/api/v1/billing/apple/notifications",
    },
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

export const appleKeysSchema = z
  .object({
    issuerId: z.string().trim().regex(/^[0-9a-fA-F-]{20,64}$/, "Enter the App Store Connect issuer id.").optional(),
    keyId: z.string().trim().regex(/^[A-Z0-9]{8,20}$/, "Enter the 10 character key id.").optional(),
    /** Contents of the .p8 file. Stored encrypted, never shown again. */
    privateKey: z.string().trim().regex(/^-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----$/, "Paste the whole .p8 file, including the BEGIN and END lines.").max(4000).optional(),
    reason: z.string().trim().min(5).max(500),
  })
  .strict();

/** App Store Connect API key (for later lookups); the private key is encrypted. Never logged or returned. */
export async function saveAppleKeys(staffId: string, input: z.infer<typeof appleKeysSchema>) {
  const put = (key: string, value: string) => prisma.billingSetting.upsert({ where: { key }, create: { key, value, updatedById: staffId }, update: { value, updatedById: staffId } });
  if (input.issuerId) await put("apple_issuer_id", input.issuerId);
  if (input.keyId) await put("apple_key_id", input.keyId);
  if (input.privateKey) await put("apple_private_key_enc", encryptText(input.privateKey));
  await billingAudit(prisma, staffId, "settings.apple_keys", "settings", "apple", null, { issuerIdChanged: !!input.issuerId, keyIdChanged: !!input.keyId, privateKeyChanged: !!input.privateKey }, input.reason);
  return getSettings();
}

export const googleKeySchema = z.object({ serviceAccountJson: z.string().trim().min(100).max(10_000), reason: z.string().trim().min(5).max(500) }).strict();

/** Google Play service account key (JSON). Stored encrypted, never shown or logged. */
export async function saveGoogleKey(staffId: string, input: z.infer<typeof googleKeySchema>) {
  let j: { type?: string; client_email?: string; private_key?: string };
  try {
    j = JSON.parse(input.serviceAccountJson);
  } catch {
    throw new AdminError("INVALID", "Paste the whole service account JSON file.");
  }
  if (j.type !== "service_account" || !j.client_email || !j.private_key?.includes("PRIVATE KEY")) throw new AdminError("INVALID", "This isn't a service account key file.");
  await prisma.billingSetting.upsert({ where: { key: "google_service_account_enc" }, create: { key: "google_service_account_enc", value: encryptText(input.serviceAccountJson), updatedById: staffId }, update: { value: encryptText(input.serviceAccountJson), updatedById: staffId } });
  await billingAudit(prisma, staffId, "settings.google_key", "settings", "google", null, { changed: true }, input.reason);
  return getSettings();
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
