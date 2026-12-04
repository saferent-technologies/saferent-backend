import { prisma } from "../../lib/prisma";
import { usageOf, type PropertyForBilling } from "../../lib/billing/entitlements";
import { propertyTypeDef } from "../../properties/catalog";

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
  return rows.map((p) => ({
    id: p.id,
    structure: (propertyTypeDef(p.propertyTypeKey)?.structure ?? "SINGLE_UNIT") as PropertyForBilling["structure"],
    archived: p.activeStatus === "ARCHIVED",
    units: p.units.map((u) => ({ occupied: u.availabilityStatus === "OCCUPIED" })),
    beds: p.rooms.flatMap((r) => r.beds).map((b) => ({ occupied: !!b.tenantId || b.availabilityStatus === "OCCUPIED" })),
  }));
}

export async function billingUsage(userId: string, freePropertyId: string | null) {
  const properties = await billingProperties(userId);
  return { properties, usage: usageOf(properties, freePropertyId) };
}
