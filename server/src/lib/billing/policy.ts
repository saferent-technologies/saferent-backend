import type { BooleanFeature } from "./catalog";
import { checkFeature, coverOf, suggestPlan, type Block, type Entitlements, type Target } from "./entitlements";
import { listingLive, type SlotState } from "./freeSlot";

/*
 * Plan checks for one property (pure). The service layer loads the owner's state and calls these.
 */

export interface PropertyBillingCtx {
  state: { slot: SlotState | null; entitlements: Entitlements };
  target: Target;
  /** This property holds the owner's free slot. */
  isFree: boolean;
}

/** A feature on a property: the free property covers listing + the first tenancy's lease / rent tracking. */
export function featureBlock(ctx: PropertyBillingCtx, feature: BooleanFeature, now = new Date()): Block | null {
  const slot = ctx.state.slot;
  if (ctx.isFree && feature === "listing" && slot && slot.listingEndsAt && !listingLive(slot, now) && !coverOf(ctx.state.entitlements.plans, ctx.target)) {
    return { reason: "FREE_USED_UP", feature, suggestedPlan: suggestPlan(ctx.state.entitlements.offers, ctx.target, feature), message: "Your free listing period has ended. Renew it once for free, or choose a plan." };
  }
  return checkFeature(ctx.state.entitlements, feature, ctx.target, { freeCovered: ctx.isFree });
}

/** A new tenancy (invitation, approved application, bed assignment): the free property's first tenancy, or a plan with leases. */
export function tenancyBlock(ctx: PropertyBillingCtx): Block | null {
  if (ctx.isFree && !ctx.state.slot?.firstLeaseId) return null;
  if (ctx.isFree && !coverOf(ctx.state.entitlements.plans, ctx.target)) {
    return { reason: "FREE_USED_UP", feature: "lease_rent_tracking", suggestedPlan: suggestPlan(ctx.state.entitlements.offers, ctx.target, "lease_rent_tracking"), message: "Your free plan covers the first tenancy only. Choose a plan to add another tenant." };
  }
  return checkFeature(ctx.state.entitlements, "lease_rent_tracking", ctx.target, { freeCovered: false });
}
