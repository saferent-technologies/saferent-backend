/*
 * Billing catalog: feature keys, default plans / add-ons / settings (seeded once, then edited in the
 * portal), and the FREE plan's features. Money in integer paise.
 */

export const FAMILIES = ["RESIDENTIAL", "PG"] as const;
export type Family = (typeof FAMILIES)[number];

/** Feature keys stored on each plan version. Boolean features gate landlord actions; numbers are allowances. */
export const BOOLEAN_FEATURES = [
  "listing",
  "lease_rent_tracking",
  "receipts_pdf",
  "maintenance_requests",
  "documents",
  "auto_rent_reminders",
  "inspections",
  "furniture_register",
  "society",
  "safety",
  "compliance",
  "qr_codes",
  "announcements",
] as const;
export const NUMBER_FEATURES = ["tenant_reports_included", "free_boosts_per_month"] as const;
export type BooleanFeature = (typeof BOOLEAN_FEATURES)[number];
export type NumberFeature = (typeof NUMBER_FEATURES)[number];
export type FeatureKey = BooleanFeature | NumberFeature;
export type FeatureMap = Partial<Record<BooleanFeature, boolean>> & Partial<Record<NumberFeature, number>>;

export const FEATURE_LABELS: Record<FeatureKey, string> = {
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

/** The FREE plan (first property): listing and the first tenancy's lease + rent tracking. */
export const FREE_FEATURES: FeatureMap = { listing: true, lease_rent_tracking: true };

const STARTER_FEATURES: FeatureMap = {
  listing: true,
  lease_rent_tracking: true,
  receipts_pdf: true,
  maintenance_requests: true,
  documents: true,
  auto_rent_reminders: false,
  inspections: false,
  furniture_register: false,
  society: false,
  safety: false,
  compliance: false,
  qr_codes: false,
  announcements: false,
  tenant_reports_included: 3,
  free_boosts_per_month: 0,
};
const PRO_FEATURES: FeatureMap = {
  ...STARTER_FEATURES,
  auto_rent_reminders: true,
  inspections: true,
  furniture_register: true,
  society: true,
  safety: true,
  compliance: true,
  qr_codes: true,
  announcements: true,
  tenant_reports_included: 10,
  free_boosts_per_month: 1,
};

/** A billing period a plan is sold for, with its own price (e.g. 1 month ₹299, 12 months ₹2,999). */
export interface PeriodOption {
  months: number;
  pricePaise: number;
}

export interface PlanSeed {
  code: string;
  name: string;
  family: Family;
  /** Bigger plans have a higher order: moving to a higher order is an upgrade, lower is a downgrade. */
  sortOrder: number;
  description: string;
  /** Units (flats / houses) for RESIDENTIAL, beds for PG. NULL = unlimited. */
  unitLimit: number | null;
  features: FeatureMap;
  periods: PeriodOption[];
}

const PG_STARTER_FEATURES: FeatureMap = { ...STARTER_FEATURES, tenant_reports_included: 3 };
const PG_PRO_FEATURES: FeatureMap = { ...PRO_FEATURES };

/**
 * Starting plans (seeded once; prices, features and limits are then set in the portal, which can also
 * add new plans). One price per period, no per seat pricing.
 */
export const DEFAULT_PLANS: PlanSeed[] = [
  {
    code: "STARTER",
    name: "Landlord Starter",
    family: "RESIDENTIAL",
    sortOrder: 1,
    description: "Up to 10 units. Leases, rent tracking, receipts, requests and documents.",
    unitLimit: 10,
    features: STARTER_FEATURES,
    periods: [
      { months: 1, pricePaise: 19_900 },
      { months: 12, pricePaise: 199_900 },
    ],
  },
  {
    code: "PRO",
    name: "Landlord Pro",
    family: "RESIDENTIAL",
    sortOrder: 2,
    description: "Unlimited units and every feature.",
    unitLimit: null,
    features: PRO_FEATURES,
    periods: [
      { months: 1, pricePaise: 49_900 },
      { months: 12, pricePaise: 499_900 },
    ],
  },
  {
    code: "PG_STARTER",
    name: "PG Starter",
    family: "PG",
    sortOrder: 1,
    description: "Up to 30 beds. Tenants, rent tracking, receipts, requests and documents.",
    unitLimit: 30,
    features: PG_STARTER_FEATURES,
    periods: [
      { months: 1, pricePaise: 29_900 },
      { months: 12, pricePaise: 299_900 },
    ],
  },
  {
    code: "PG_PRO",
    name: "PG Pro",
    family: "PG",
    sortOrder: 2,
    description: "Unlimited beds and every feature.",
    unitLimit: null,
    features: PG_PRO_FEATURES,
    periods: [
      { months: 1, pricePaise: 79_900 },
      { months: 12, pricePaise: 799_900 },
    ],
  },
];

export const DEFAULT_ADDONS = [
  { code: "OWNERSHIP_VERIFICATION", name: "Ownership verification (per property)", pricePaise: 29_900, meta: { firstFree: true, per: "PROPERTY" } },
  { code: "TENANT_REPORT", name: "Tenant report", pricePaise: 9_900, meta: { per: "REPORT" } },
  { code: "LISTING_BOOST_7", name: "Listing boost, 7 days", pricePaise: 29_900, meta: { days: 7, per: "UNIT" } },
  { code: "LISTING_BOOST_15", name: "Listing boost, 15 days", pricePaise: 49_900, meta: { days: 15, per: "UNIT" } },
  { code: "LISTING_BOOST_30", name: "Listing boost, 30 days", pricePaise: 79_900, meta: { days: 30, per: "UNIT" } },
] as const;

export interface BillingSettings {
  gst_percent: number;
  grace_days: number;
  reminder_days: number[];
  refund_window_days: number;
  free_pg_months: number;
  free_pg_beds: number;
  free_listing_days: number;
  free_listing_renewals: number;
  invoice_prefix: string;
  company_name: string;
  company_address: string;
  company_gstin: string;
  /** State of the company's GST registration (intra state → CGST + SGST, else IGST). */
  company_state: string;
  sac_code: string;
  approval_limit_paise: number;
  order_expiry_minutes: number;
  support_extend_limit_days: number;
  sales_trial_limit_days: number;
  referral_reward_days: number;
  /** Rollout switch: false = entitlement checks are logged but never block (402) a request. */
  enforce: boolean;
}

export const DEFAULT_BILLING_SETTINGS: BillingSettings = {
  gst_percent: 18,
  grace_days: 7,
  reminder_days: [15, 7, 1, 0],
  refund_window_days: 7,
  free_pg_months: 6,
  free_pg_beds: 10,
  free_listing_days: 90,
  free_listing_renewals: 1,
  invoice_prefix: "SR",
  company_name: "SafeRent Technologies",
  company_address: "",
  company_gstin: "",
  company_state: "Telangana",
  sac_code: "998314",
  approval_limit_paise: 500_000,
  order_expiry_minutes: 30,
  support_extend_limit_days: 15,
  sales_trial_limit_days: 30,
  referral_reward_days: 30,
  enforce: false,
};
