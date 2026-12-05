import { useState } from "react";
import { fetchBlob } from "@/services/api";
import { errorMessage } from "@/utils/errors";

/** Paise → "₹1,999" or "₹1,999.50". */
export function rupees(paise: number | null | undefined): string {
  const r = Number(paise ?? 0) / 100;
  return `₹${r.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })}`;
}
/** "1999.5" (form) → paise. */
export const toPaise = (rupeeText: string) => Math.round(Number(rupeeText || 0) * 100);
export const toRupeeText = (paise: number | null | undefined) => (paise == null ? "" : String(Number(paise) / 100));

export const PLAN_STATUS_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "brand"> = { ACTIVE: "success", GRACE: "warning", EXPIRED: "danger", CANCELLED: "neutral", NONE: "neutral", PAID: "success", CREATED: "brand", FAILED: "danger", PENDING: "warning", PROCESSED: "success", PENDING_APPROVAL: "warning", PAUSED: "neutral", DRAFT: "neutral", ARCHIVED: "neutral", REDEEMED: "success", RESERVED: "brand", RELEASED: "neutral", IN_USE: "brand", USED_UP: "neutral", RESET: "warning", AVAILABLE: "success", RECEIVED: "brand", IGNORED: "neutral", CAPTURED: "success", REFUNDED: "warning", PARTIALLY_REFUNDED: "warning" };

/** Save a protected file (PDF / CSV) from the API. */
export async function download(path: string, filename: string) {
  const blob = await fetchBlob(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Busy / error state for one form submit. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, submit };
}

export const GROUP_LABELS: Record<string, string> = { RESIDENTIAL: "Homes and flats", PG: "PG and hostels", COMMERCIAL: "Commercial", LAND: "Land and plots", ALL: "Complete (all types)" };
export const unitWord = (family: string) => (family === "PG" ? "beds" : "units");

export const FEATURE_LABELS: Record<string, string> = {
  listing: "List properties",
  lease_rent_tracking: "Leases and rent tracking",
  receipts_pdf: "Rent receipts (PDF)",
  maintenance_requests: "Maintenance requests",
  documents: "Documents",
  auto_rent_reminders: "Automatic rent reminders",
  inspections: "Inspections and move-out comparison",
  furniture_register: "Furniture register",
  society: "Society details",
  safety: "Safety and emergency",
  compliance: "Compliance",
  qr_codes: "QR codes",
  announcements: "Announcements",
  tenant_reports_included: "Tenant reports included",
  free_boosts_per_month: "Free listing boosts per month",
};
