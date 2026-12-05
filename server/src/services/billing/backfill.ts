import { backfillSlot } from "../../lib/billing/freeSlot";
import { prisma } from "../../lib/prisma";
import { slotData } from "./hooks";
import { billingSettings } from "./settings";
import { freeSlotOf } from "./state";
import { typeInfo } from "./usage";

/*
 * One time backfill (runs at startup until it finishes once): landlords who already had properties
 * before billing went live get their free slot on their oldest property. Safe to repeat: anyone whose
 * person already has a slot row is skipped. Logs counts only.
 */

const FLAG = "free_slot_backfill_v1";

export async function backfillFreeSlots(now = new Date()): Promise<{ assigned: number; usedUp: number; skipped: number } | null> {
  if (await prisma.billingSetting.findUnique({ where: { key: FLAG } })) return null;
  const s = await billingSettings();
  const owners = await prisma.property.groupBy({ by: ["ownerId"], where: { revisionOfId: null } });
  let assigned = 0;
  let usedUp = 0;
  let skipped = 0;
  let failed = 0;
  for (const { ownerId } of owners) {
    try {
      const { row, identityKey } = await freeSlotOf(ownerId);
      if (row) {
        skipped++;
        continue;
      }
      // Oldest live property (archived ones don't hold the free chance).
      const oldest = await prisma.property.findFirst({
        where: { ownerId, revisionOfId: null, activeStatus: { not: "ARCHIVED" } },
        orderBy: { createdAt: "asc" },
        select: { id: true, propertyTypeKey: true, publicationStatus: true },
      });
      if (!oldest) {
        skipped++;
        continue;
      }
      const leases = await prisma.lease.findMany({ where: { propertyId: oldest.id }, select: { id: true, status: true, startDate: true, endedAt: true } });
      const t = typeInfo(oldest.propertyTypeKey);
      const slot = backfillSlot({ propertyId: oldest.id, kind: t.group === "PG" ? "PG_BEDS" : "UNIT", leases, listed: oldest.publicationStatus === "PUBLISHED", now }, s);
      // Another account of the same person may have been handled a moment ago.
      if (await prisma.billingFreeSlot.findFirst({ where: { identityKey }, select: { id: true } })) {
        skipped++;
        continue;
      }
      await prisma.billingFreeSlot.create({ data: { identityKey, userId: ownerId, ...slotData(slot) } });
      if (slot.status === "USED_UP") usedUp++;
      else assigned++;
    } catch {
      failed++;
      console.error("[billing] free slot backfill failed for one landlord");
    }
  }
  // Any failure: run again at the next start (done landlords are skipped).
  if (failed) {
    console.warn("[billing] free slot backfill incomplete", { assigned, usedUp, skipped, failed });
    return { assigned, usedUp, skipped };
  }
  await prisma.billingSetting.create({ data: { key: FLAG, value: { doneAt: now.toISOString(), assigned, usedUp, skipped } } });
  console.info("[billing] free slot backfill done", { assigned, usedUp, skipped });
  return { assigned, usedUp, skipped };
}
