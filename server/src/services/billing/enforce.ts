import type { Prisma } from "@prisma/client";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { REASONS } from "../../config/constants";
import type { BooleanFeature, Family } from "../../lib/billing/catalog";
import { checkUnitSlot, familyOf, suggestFor, unitsOf, type Block, type PropertyForBilling } from "../../lib/billing/entitlements";
import { featureBlock, tenancyBlock } from "../../lib/billing/policy";
import { canClaim, freeCapacity } from "../../lib/billing/freeSlot";
import { AppError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { ROLE_INFO } from "../../rbac/catalog";
import { propertyKey } from "../../properties/service";
import { billingSettings } from "./settings";
import { billingStateOf, slotState } from "./state";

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
  const row = await prisma.property.findFirst({ where, select: { id: true, ownerId: true, revisionOfId: true } });
  if (!row) return null;
  // A change request copy counts as its live property.
  const property = { id: row.revisionOfId ?? row.id, ownerId: row.ownerId };
  const state = await billingStateOf(property.ownerId);
  const bp = state.properties.find((p) => p.id === property.id);
  const structure: PropertyForBilling["structure"] = bp?.structure ?? "SINGLE_UNIT";
  const family = familyOf(structure);
  const isFree = !!state.slot && state.slot.status === "IN_USE" && state.slot.propertyId === property.id;
  return { property, state, family, structure, isFree, billingProperty: bp ?? null };
}
type Ctx = NonNullable<Awaited<ReturnType<typeof propertyContext>>>;

/** Adding units / beds to a property. */
export async function unitsBlock(ctx: Ctx, adding: number): Promise<Block | null> {
  if (adding <= 0) return null;
  const fam = ctx.state.entitlements.families[ctx.family];
  if (ctx.isFree && !fam.live) {
    const s = await billingSettings();
    const cap = freeCapacity(ctx.state.slot!.kind ?? "UNIT", s);
    const current = ctx.billingProperty ? unitsOf(ctx.billingProperty).units : 0;
    // An apartment / building with no flats yet counts as 0 here (unitsOf rounds it up to 1).
    const counted = ctx.family === "PG" || (ctx.billingProperty?.units.length ?? 0) > 0 ? current : 0;
    if (counted + adding <= cap) return null;
    return { reason: "UNIT_LIMIT", suggestedPlan: suggestFor(ctx.family, null), message: ctx.family === "PG" ? `The free plan covers up to ${cap} beds. Choose a plan to add more.` : "The free plan covers one unit. Choose a plan to add more." };
  }
  if (ctx.isFree) return null; // the free property doesn't count against a plan
  return checkUnitSlot(ctx.state.entitlements, ctx.family, adding, { freeClaimable: false });
}

/** New property (checked in createProperty once the owner is known). */
export async function newPropertyBlock(req: Request, ownerId: string, structure: PropertyForBilling["structure"]): Promise<void> {
  if (!(await active(req))) return;
  const s = await billingSettings();
  const state = await billingStateOf(ownerId);
  const family = familyOf(structure);
  const claimable = !state.entitlements.families[family].live && canClaim(state.free.row ? slotState(state.free.row) : null, "__new__") && state.properties.filter((p) => !p.archived).length === 0;
  const b = checkUnitSlot(state.entitlements, family, structure === "ROOMS_BEDS" ? 0 : 1, { freeClaimable: claimable, freeKind: family === "PG" ? "PG_BEDS" : "UNIT", freeBedsLimit: s.free_pg_beds });
  if (b) throw planRequiredError(b);
}

/** Remember that a paid-only feature was used in this period (refund window rule). Best effort. */
function markPaidUse(ctx: { state: Ctx["state"] }, family: Family) {
  const sub = ctx.state.subs.find((s) => s.family === family && (s.status === "ACTIVE" || s.status === "GRACE"));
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
      if (paidUse && !ctx.isFree) markPaidUse(ctx, ctx.family);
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
        const fam = (["RESIDENTIAL", "PG"] as const).find((f) => state.entitlements.families[f].features[feature]);
        if (fam) markPaidUse({ state }, fam);
        return next();
      }
      const anyExpired = state.subs.find((s) => s.status === "EXPIRED" || s.status === "CANCELLED");
      next(planRequiredError({ reason: anyExpired ? "EXPIRED" : "FEATURE", feature, suggestedPlan: "PRO", message: anyExpired ? "Your plan has expired. Renew it to continue." : "Upgrade your plan to use this feature." }));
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
