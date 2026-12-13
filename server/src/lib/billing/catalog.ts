/*
 * Billing catalog: feature keys, default plans / add-ons / settings (seeded once, then edited in the
 * portal), and the FREE plan's features. Money in integer paise.
 */

/**
 * Plan groups. A landlord has at most one plan per group. Each property belongs to one group by its type
 * (PG / hostel → PG, commercial types → COMMERCIAL, land → LAND, other homes → RESIDENTIAL). ALL is the
 * Complete plan: every property type and every feature.
 */
export const FAMILIES = ["RESIDENTIAL", "PG", "COMMERCIAL", "LAND", "ALL"] as const;
export type Family = (typeof FAMILIES)[number];
export type PropertyGroup = Exclude<Family, "ALL">;
export const GROUP_LABELS: Record<Family, string> = { RESIDENTIAL: "Homes and flats", PG: "PG and hostels", COMMERCIAL: "Commercial", LAND: "Land and plots", ALL: "All property types" };
/** Group of a property type (catalog category + structure). */
export function groupOfType(category: string | undefined, structure: string | undefined): PropertyGroup {
  if (structure === "ROOMS_BEDS") return "PG";
  if (category === "COMMERCIAL") return "COMMERCIAL";
  if (category === "LAND") return "LAND";
  return "RESIDENTIAL";
}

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
  /** Bigger plans have a higher order: moving to a higher order in the same group is an upgrade. */
  sortOrder: number;
  description: string;
  /** Units (flats / houses / shops / plots), or beds for PG. NULL = unlimited. */
  unitLimit: number | null;
  /** Property type keys this plan covers. NULL = every type of its group (ALL: every type). */
  propertyTypes: string[] | null;
  features: FeatureMap;
  periods: PeriodOption[];
}

const PG_STARTER_FEATURES: FeatureMap = { ...STARTER_FEATURES, tenant_reports_included: 3 };
const ALL_FEATURES: FeatureMap = { ...PRO_FEATURES, tenant_reports_included: 25, free_boosts_per_month: 3 };
const LAND_FEATURES: FeatureMap = { ...STARTER_FEATURES, maintenance_requests: false, tenant_reports_included: 0 };
const month = (m: number, y: number): PeriodOption[] => [
  { months: 1, pricePaise: m },
  { months: 12, pricePaise: y },
];

/**
 * Starting plans (seeded once; prices, features, limits and property types are then set in the
 * portal, which can also add new plans). One price per period, no per seat pricing.
 */
export const DEFAULT_PLANS: PlanSeed[] = [
  { code: "STARTER", name: "Landlord Starter", family: "RESIDENTIAL", sortOrder: 1, description: "Homes and flats, up to 10 units. Leases, rent tracking, receipts, requests and documents.", unitLimit: 10, propertyTypes: null, features: STARTER_FEATURES, periods: month(19_900, 199_900) },
  { code: "PRO", name: "Landlord Pro", family: "RESIDENTIAL", sortOrder: 2, description: "Homes and flats, unlimited units and every feature.", unitLimit: null, propertyTypes: null, features: PRO_FEATURES, periods: month(49_900, 499_900) },
  { code: "PG_STARTER", name: "PG Starter", family: "PG", sortOrder: 1, description: "PG and hostels, up to 30 beds.", unitLimit: 30, propertyTypes: null, features: PG_STARTER_FEATURES, periods: month(29_900, 299_900) },
  { code: "PG_PRO", name: "PG Pro", family: "PG", sortOrder: 2, description: "PG and hostels, unlimited beds and every feature.", unitLimit: null, propertyTypes: null, features: PRO_FEATURES, periods: month(79_900, 799_900) },
  { code: "COMMERCIAL_PRO", name: "Commercial", family: "COMMERCIAL", sortOrder: 2, description: "Offices, shops, showrooms, warehouses and more. Every feature.", unitLimit: null, propertyTypes: null, features: PRO_FEATURES, periods: month(99_900, 999_900) },
  { code: "LAND", name: "Land and plots", family: "LAND", sortOrder: 1, description: "Plots and land on rent or lease.", unitLimit: null, propertyTypes: null, features: LAND_FEATURES, periods: month(14_900, 149_900) },
  { code: "COMPLETE", name: "SafeRent Complete", family: "ALL", sortOrder: 10, description: "Every property type and every feature in the app.", unitLimit: null, propertyTypes: null, features: ALL_FEATURES, periods: month(149_900, 1_499_900) },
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
  /** Apple In-App Purchase (iOS). */
  apple_bundle_id: string;
  /** App Store environments whose transactions are accepted: Production and / or Sandbox. */
  apple_environments: string[];
  /** Apple's commission recorded as a fee: 15 (Small Business Program) or 30. */
  apple_fee_percent: number;
  /** Android package (Play Console). */
  google_package_name: string;
  /** Google Play service fee % on Play Billing; on Razorpay picked on the choice screen it is 4 points lower. */
  google_fee_percent: number;
  /** Pub/Sub push subscription: audience (our RTDN URL) and the push service account email. */
  google_rtdn_audience: string;
  google_rtdn_email: string;
  /** Starting Android / iOS price = web price + this % (rounded to a store price). Editable per period later. */
  android_price_uplift_percent: number;
  ios_price_uplift_percent: number;
  /** Prefix for suggested App Store product ids. */
  apple_product_prefix: string;
  /** Reminders outside the apps (website renew link). Respect user consent and quiet hours. */
  reminder_channels: { sms: boolean; whatsapp: boolean; email: boolean };
  /** MSG91 Flow template id per reminder type (DLT approved). Variables: plan, when, link. */
  sms_templates: Partial<Record<"PLAN_RENEW_REMINDER" | "PLAN_GRACE" | "PLAN_EXPIRED" | "FREE_ENDING", string>>;
  /** WhatsApp template name per reminder type (approved by Meta). Body variables: plan, when, link. */
  whatsapp_templates: Partial<Record<"PLAN_RENEW_REMINDER" | "PLAN_GRACE" | "PLAN_EXPIRED" | "FREE_ENDING", string>>;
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
  apple_bundle_id: "com.saferenttechnologies.ios",
  apple_environments: ["Production", "Sandbox"],
  apple_fee_percent: 15,
  google_package_name: "com.saferent.app",
  google_fee_percent: 15,
  google_rtdn_audience: "",
  google_rtdn_email: "",
  android_price_uplift_percent: 15,
  ios_price_uplift_percent: 25,
  apple_product_prefix: "com.saferenttechnologies.ios",
  reminder_channels: { sms: true, whatsapp: true, email: true },
  sms_templates: {},
  whatsapp_templates: {},
};
