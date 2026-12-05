import { groupOfType } from "../../lib/billing/catalog";
import type { PropertyForBilling } from "../../lib/billing/entitlements";
import { prisma } from "../../lib/prisma";
import { propertyTypeDef } from "../../properties/catalog";

/** Billing view of a property type: its group and structure. */
export function typeInfo(typeKey: string) {
  const def = propertyTypeDef(typeKey);
  return { typeKey, group: groupOfType(def?.category, def?.structure), structure: (def?.structure ?? "SINGLE_UNIT") as PropertyForBilling["structure"], typeLabel: def?.label ?? typeKey };
}

/** A landlord's properties as billing sees them (live listings only, not change-request copies). */
export async function billingProperties(userId: string): Promise<PropertyForBilling[]> {
  const rows = await prisma.property.findMany({
    where: { ownerId: userId, revisionOfId: null },
    select: {
      id: true,
      propertyTypeKey: true,
      activeStatus: true,
      units: { where: { activeStatus: { not: "ARCHIVED" } }, select: { availabilityStatus: true } },
      rooms: { select: { beds: { where: { activeStatus: { not: "ARCHIVED" } }, select: { availabilityStatus: true, tenantId: true } } } },
    },
  });
  return rows.map((p) => {
    const t = typeInfo(p.propertyTypeKey);
    return {
      id: p.id,
      typeKey: t.typeKey,
      group: t.group,
      structure: t.structure,
      archived: p.activeStatus === "ARCHIVED",
      units: p.units.map((u) => ({ occupied: u.availabilityStatus === "OCCUPIED" })),
      beds: p.rooms.flatMap((r) => r.beds).map((b) => ({ occupied: !!b.tenantId || b.availabilityStatus === "OCCUPIED" })),
    };
  });
}
