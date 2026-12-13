import { effectiveStatus, liveStatus } from "../../lib/billing/allowances";
import type { Prisma } from "@prisma/client";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { REASONS } from "../../config/constants";
import type { BooleanFeature } from "../../lib/billing/catalog";
import { checkUnitSlot, coverOf, suggestPlan, unitsOf, type Block, type Target } from "../../lib/billing/entitlements";
import { featureBlock, tenancyBlock } from "../../lib/billing/policy";
import { canClaim, freeCapacity } from "../../lib/billing/freeSlot";
import { AppError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { ROLE_INFO } from "../../rbac/catalog";
import { propertyKey } from "../../properties/service";
import { billingSettings } from "./settings";
import { billingStateOf, slotState } from "./state";
import { typeInfo } from "./usage";

export { featureBlock, tenancyBlock };

/*
 * Plan enforcement. Every check is OFF until billing setting `enforce` is true (portal switch).
 * Staff are never blocked. The plan that counts is the property owner's (managers and agents act on
 * the owner's plan). A block is always HTTP 402, errorCode PLAN_REQUIRED,
 * details { feature, suggestedPlan, reason }.
 */

export function planRequiredError(b: Block): AppError {
  return new AppError("payment-required", REASONS.PLAN_REQUIRED, b.message, { feature: b.feature ?? null, suggestedPlan: b.suggestedPlan, reason: b.reason });
}

const isStaff = (req: Request) => !!req.user && req.user.roles.some((r) => ROLE_INFO[r]?.isStaff);

async function active(req: Request): Promise<boolean> {
  if (isStaff(req)) return false;
  return (await billingSettings()).enforce;
}

/** The owner's billing picture for one property. */
export async function propertyContext(where: Prisma.PropertyWhereInput) {
  const row = await prisma.property.findFirst({ where, select: { id: true, ownerId: true, revisionOfId: true, propertyTypeKey: true } });
  if (!row) return null;
  // A change request copy counts as its live property.
  const property = { id: row.revisionOfId ?? row.id, ownerId: row.ownerId };
  const state = await billingStateOf(property.ownerId);
  const bp = state.properties.find((p) => p.id === property.id) ?? null;
  const t = typeInfo(row.propertyTypeKey);
  const target: Target = { typeKey: t.typeKey, group: t.group, typeLabel: t.typeLabel };
  const isFree = !!state.slot && state.slot.status === "IN_USE" && state.slot.propertyId === property.id;
  return { property, state, target, structure: t.structure, isFree, billingProperty: bp };
}
type Ctx = NonNullable<Awaited<ReturnType<typeof propertyContext>>>;

/** Adding units / beds to a property. */
export async function unitsBlock(ctx: Ctx, adding: number): Promise<Block | null> {
  if (adding <= 0) return null;
  const covered = !!coverOf(ctx.state.entitlements.plans, ctx.target);
  if (ctx.isFree && !covered) {
    const s = await billingSettings();
    const cap = freeCapacity(ctx.state.slot!.kind ?? "UNIT", s);
    const current = ctx.billingProperty ? unitsOf(ctx.billingProperty).units : 0;
    // An apartment / building with no flats yet counts as 0 here (unitsOf rounds it up to 1).
    const counted = ctx.target.group === "PG" || (ctx.billingProperty?.units.length ?? 0) > 0 ? current : 0;
    if (counted + adding <= cap) return null;
    return { reason: "UNIT_LIMIT", suggestedPlan: suggestPlan(ctx.state.entitlements.offers, ctx.target), message: ctx.target.group === "PG" ? `You have reached the ${cap} bed limit of the free plan. Choose a plan to add more.` : "You have reached the 1 unit limit of the free plan. Choose a plan to add more." };
  }
  if (ctx.isFree) return null; // the free property doesn't count against a plan
  return checkUnitSlot(ctx.state.entitlements, ctx.target, adding, { freeClaimable: false });
}

/** New property (checked in createProperty once the owner is known). */
export async function newPropertyBlock(req: Request, ownerId: string, typeKey: string): Promise<void> {
  if (!(await active(req))) return;
  const s = await billingSettings();
  const state = await billingStateOf(ownerId);
  const t = typeInfo(typeKey);
  const target: Target = { typeKey: t.typeKey, group: t.group, typeLabel: t.typeLabel };
  const claimable = !coverOf(state.entitlements.plans, target) && canClaim(state.free.row ? slotState(state.free.row) : null, "__new__") && state.properties.filter((p) => !p.archived).length === 0;
  const b = checkUnitSlot(state.entitlements, target, t.structure === "ROOMS_BEDS" ? 0 : 1, { freeClaimable: claimable, freeKind: t.group === "PG" ? "PG_BEDS" : "UNIT", freeBedsLimit: s.free_pg_beds });
  if (b) throw planRequiredError(b);
}

/** Remember that a paid-only feature was used in this period (refund window rule). Best effort. */
function markPaidUse(state: Ctx["state"], planCode: string | undefined) {
  const sub = state.subs.find((s) => s.version.plan.code === planCode && (s.status === "ACTIVE" || s.status === "GRACE"));
  if (!sub || sub.paidFeatureUsedAt) return;
  void prisma.billingSubscription.updateMany({ where: { id: sub.id, paidFeatureUsedAt: null }, data: { paidFeatureUsedAt: new Date() } }).catch(() => undefined);
}

type Resolver = (req: Request) => Promise<Prisma.PropertyWhereInput | null>;
const byPropertyParam: Resolver = async (req) => propertyKey(req);
export const byLeaseParam =
  (name = "leaseId"): Resolver =>
  async (req) => {
    const id = String(req.params[name] ?? "");
    const lease = await prisma.lease.findFirst({ where: { OR: [{ id }, { code: id }] }, select: { propertyId: true } });
    return lease ? { id: lease.propertyId } : null;
  };

function gate(resolve: Resolver, check: (ctx: Ctx, req: Request) => Promise<Block | null> | Block | null, paidUse = false): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    void (async () => {
      if (!(await active(req))) return next();
      const where = await resolve(req);
      const ctx = where ? await propertyContext(where) : null;
      if (!ctx) return next(); // the handler answers 404
      const b = await check(ctx, req);
      if (b) return next(planRequiredError(b));
      if (paidUse && !ctx.isFree) markPaidUse(ctx.state, coverOf(ctx.state.entitlements.plans, ctx.target)?.planCode);
      next();
    })().catch(next);
  };
}

/** Feature on a property route (:propertyId). */
export const requireFeature = (feature: BooleanFeature, resolve: Resolver = byPropertyParam) => gate(resolve, (ctx) => featureBlock(ctx, feature), feature !== "listing" && feature !== "lease_rent_tracking");
/** New tenancy on a property route (invite, bed assignment). */
export const requireTenancy = (resolve: Resolver = byPropertyParam) => gate(resolve, (ctx) => tenancyBlock(ctx));
/** Units / beds added on a property route. */
export const requireUnits = (adding: (req: Request) => number) => gate(byPropertyParam, (ctx, req) => unitsBlock(ctx, adding(req)));

/** Account level feature (no property): any live plan with the feature. */
export function requireAccountFeature(feature: BooleanFeature): RequestHandler {
  return (req, _res, next) => {
    void (async () => {
      if (!(await active(req)) || !req.user) return next();
      const state = await billingStateOf(req.user.id);
      if (state.entitlements.features[feature]) {
        markPaidUse(state, state.entitlements.plans.find((p) => p.live && p.features[feature])?.planCode);
        return next();
      }
      const anyExpired = state.subs.find((s) => !liveStatus(effectiveStatus(s)));
      const offer = [...state.entitlements.offers].filter((o) => o.features[feature]).sort((a, b) => (a.family === "ALL" ? 1 : 0) - (b.family === "ALL" ? 1 : 0) || a.sortOrder - b.sortOrder)[0];
      next(planRequiredError({ reason: anyExpired ? "EXPIRED" : "FEATURE", feature, suggestedPlan: anyExpired ? anyExpired.version.plan.code : (offer?.code ?? "COMPLETE"), message: anyExpired ? "Your plan has expired. Renew it to continue." : "This feature isn't included in your current plan. Upgrade to use it." }));
    })().catch(next);
  };
}

/** Inline tenancy check for handlers that only know the property after loading (application approval). */
export async function assertTenancy(req: Request, where: Prisma.PropertyWhereInput): Promise<void> {
  if (!(await active(req))) return;
  const ctx = await propertyContext(where);
  if (!ctx) return;
  const b = tenancyBlock(ctx);
  if (b) throw planRequiredError(b);
}
