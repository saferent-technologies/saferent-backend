import { istDate } from "./dates";

/** Indian financial year (April to March, IST) of an instant: "2026-27". */
export function financialYear(d: Date): string {
  const [y, m] = istDate(d).split("-").map(Number) as [number, number];
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** SR/2026-27/000123 */
export function invoiceNumber(prefix: string, fy: string, sequence: number): string {
  return `${prefix}/${fy}/${String(sequence).padStart(6, "0")}`;
}

/** Same state as the company's GST registration → CGST + SGST; else IGST. Unknown state → the company's state. */
export function isIntraState(customerState: string | null | undefined, companyState: string): boolean {
  if (!customerState?.trim()) return true;
  return customerState.trim().toLowerCase() === companyState.trim().toLowerCase();
}
