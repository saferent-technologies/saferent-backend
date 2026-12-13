/** Shapes returned by /api/v1 property endpoints (see docs/openapi.json). */

export type Disclosure = "YES" | "NO" | "NOT_APPLICABLE" | "NOT_DISCLOSED";
export const DISCLOSURE: Disclosure[] = ["YES", "NO", "NOT_APPLICABLE", "NOT_DISCLOSED"];
export const PUBLICATION_STATUSES = ["DRAFT", "PENDING_VERIFICATION", "APPROVED", "REJECTED", "PUBLISHED"] as const;
export const ACTIVE_STATUSES = ["ACTIVE", "INACTIVE", "SUSPENDED", "ARCHIVED"] as const;
export const AVAILABILITY = ["AVAILABLE", "OCCUPIED", "RESERVED", "UNDER_MAINTENANCE", "NOT_AVAILABLE"] as const;

export type FieldType = "text" | "textarea" | "integer" | "decimal" | "money" | "boolean" | "disclosure" | "select" | "multiselect" | "date";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  min?: number;
  max?: number;
  maxLength?: number;
  help?: string;
  requiredWhen?: { field: string; equals: string };
  /** Shown only when another field has this value (e.g. meals when food is provided). */
  visibleWhen?: { field: string; equals: string };
  placeholder?: string;
}

/** Amenity catalogue item (GET /amenities). */
export interface AmenityItem {
  key: string;
  label: string;
  categories: string[];
  /** BUILDING = common, UNIT = inside a flat / house / shop, PG_ROOM = inside a PG room. */
  scope: "BUILDING" | "UNIT" | "PG_ROOM";
  propertyTypes: string[] | null;
}

export interface PropertyTypeDef {
  key: string;
  label: string;
  structure: "MULTI_UNIT" | "VILLA" | "SINGLE_UNIT" | "ROOMS_BEDS";
  /** False when an admin has turned this type off: existing listings still open, new ones can't be added. */
  enabled: boolean;
  category: string;
  unitKind: string | null;
  unitLabel: string | null;
  listingTypes: string[];
  floorWise: boolean;
  buildingFields: FieldDef[];
  unitFields: FieldDef[];
}

export interface PropertyTypesResponse {
  categories: Array<{ key: string; label: string; types: PropertyTypeDef[] }>;
  wizardSteps: Array<{ step: number; key: string; title: string }>;
  enums: Record<string, string[]>;
}

export interface Charge {
  id?: string;
  kind: string;
  label: string;
  billing: string;
  amount: string | null;
  frequency: string | null;
  notes?: string | null;
}

export interface CostLine {
  kind: string;
  label: string;
  amount: string | null;
  frequency: string | null;
  monthlyEquivalent: string | null;
  notes: string | null;
}

export interface CostBreakdown {
  monthlyRent: string | null;
  securityDeposit: string | null;
  includedInRent: CostLine[];
  fixed: CostLine[];
  usageBased: CostLine[];
  oneTime: CostLine[];
  notDisclosed: CostLine[];
  notApplicable: CostLine[];
  estimate: { monthly: string; isEstimate: true; basis: string; excludes: string[] } | null;
  estimateUnavailableReason: string | null;
}

export interface Pricing {
  id: string;
  monthlyRent: string | null;
  securityDeposit: string | null;
  advanceRentMonths: number | null;
  rentDueDay: number | null;
  lateFeePolicy: string | null;
  lockInPeriodMonths: number | null;
  noticePeriodDays: number | null;
  rentIncreasePolicy: string | null;
  agreementCharges: string | null;
  agreementChargesPaidBy: string;
  refundPolicy: string | null;
  otherTerms: string | null;
  rentNegotiable: Disclosure;
  charges: Charge[];
  breakdown?: CostBreakdown;
}

export type Utilities = Record<string, string | number | null> & { id?: string };
export type Policy = Record<string, unknown> & { additionalRules?: Array<{ title: string; description: string }> | null };

export interface Unit {
  id: string;
  code: string;
  kind: string;
  name: string | null;
  unitNumber: string | null;
  floorNumber: number | null;
  bhkType: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  balconies: number | null;
  kitchenCount: number | null;
  livingRoomCount: number | null;
  builtUpArea: string | null;
  carpetArea: string | null;
  plotArea: string | null;
  furnishing: string;
  configuration: string | null;
  totalFloors: number | null;
  parkingCapacity: number | null;
  parkingDetails: string | null;
  availableFrom: string | null;
  /** Occupied flats: ACTIVE lease info (property detail only). */
  occupancy?: Occupancy | null;
  pendingInvitation?: PendingInvitation | null;
  availableNow?: boolean;
  availabilityLabel?: string;
  availabilityStatus: string;
  activeStatus: string;
  attributes: Record<string, unknown>;
  floors?: Array<{ id: string; floorNumber: number; label: string | null; bedrooms: number; bathrooms: number; kitchens: number; livingRooms: number; balconies: number; additionalDetails: string | null }>;
  /** The flat's own amenities (apartments: the building's common ones are on the property). */
  amenities?: Array<{ id: string; key: string; label: string; status: Disclosure; notes: string | null }>;
  pricing?: Pricing | null;
  utilities?: Utilities | null;
  version: number;
}

/** ACTIVE lease of a flat / bed / whole property (property detail only). */
export interface Occupancy {
  leaseId: string;
  tenantName: string;
  since: string;
  leaseEnds: string;
  movingOutOn: string | null;
  dateChanges: Array<{ id: string; field: string; from: string; to: string; reason: string; changedBy: string; at: string }>;
}

/** A pending, unexpired invitation for this flat / bed / property — no second invite until it's answered. */
export interface PendingInvitation {
  id: string;
  code: string;
  recipientName: string;
  expiresAt: string;
}

export interface Bed {
  occupancy?: Occupancy | null;
  pendingInvitation?: PendingInvitation | null;
  id: string;
  code: string;
  bedNumber: string;
  rent: string | null;
  tenantId?: string | null;
  availabilityStatus: string;
  activeStatus?: string;
  version?: number;
}

export interface Room {
  /** Amenities of this room (PG / hostel). */
  amenities?: Array<{ id: string; key: string; label: string; status: Disclosure; notes: string | null }>;
  id: string;
  code: string;
  roomNumber: string;
  floorNumber: number | null;
  sharingType: string;
  customSharing: number | null;
  attachedBathroom: Disclosure;
  acAvailable: Disclosure;
  rentPerBed: string | null;
  securityDeposit: string | null;
  availabilityStatus: string;
  beds: Bed[];
  availableBeds?: number;
  occupiedBeds?: number;
  version?: number;
}

export interface CompletenessSection {
  key: string;
  label: string;
  weight: number;
  ratio: number;
  points: number;
  missing: string[];
}

export interface PropertySummary {
  /** A change request is open (draft / under verification / rejected). */
  hasDraftChanges?: boolean;
  changesStatus?: string | null;
  id: string;
  code: string;
  title: string | null;
  name: string | null;
  category: string;
  propertyType: string;
  propertyTypeLabel: string;
  structure: PropertyTypeDef["structure"] | null;
  listingType: string;
  locality: string | null;
  city: string | null;
  state: string | null;
  activeStatus: string;
  publicationStatus: string;
  verificationStatus: string;
  completenessScore: number;
  rentFrom: string | null;
  rentTo: string | null;
  availableCount: number;
  occupiedCount: number;
  wizardStep: number;
  owner: { id: string; fullName: string } | null;
  coverImageId: string | null;
  submittedAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface PropertyDetail extends PropertySummary {
  /** Video tours (one per place): the building, a flat or a room. Owners / staff see every status. */
  videos?: PropertyVideo[];
  /** Private: owner / managers / staff only. */
  ownership?: {
    ownerType: "INDIVIDUAL" | "JOINT" | "COMPANY";
    ownershipType: "SOLE" | "JOINT";
    companyName: string | null;
    ownerSharePercent: number | null;
    coOwners: Array<{ name: string; phone?: string | null; email?: string | null; relation?: string | null; sharePercent: number }>;
    representative: { name: string; phone: string; email?: string | null; relation: string; authorityType: string } | null;
    updatedAt: string;
  } | null;
  /** Whole-property lease (single-unit types). */
  occupancy?: Occupancy | null;
  pendingInvitation?: PendingInvitation | null;
  description: string | null;
  addressLine: string | null;
  country: string;
  pincode: string | null;
  latitude: string | null;
  longitude: string | null;
  building: Record<string, unknown>;
  moderationNote: string | null;
  ownerId: string;
  type: (Omit<PropertyTypeDef, "unitKind" | "unitLabel" | "floorWise"> & { unitKind?: string; unitLabel?: string; floorWise?: boolean }) | null;
  units: Unit[];
  rooms: Room[];
  utilities: Utilities | null;
  policy: Policy | null;
  amenities: Array<{ id: string; key: string; label: string; status: Disclosure; notes: string | null }>;
  pricing: Pricing | null;
  images: Array<{ id: string; unitId: string | null; roomId: string | null; inspectionId: string | null; category: string; slot: number | null; displayOrder: number; status: string; createdAt: string }>;
  documents: Array<{ id: string; code: string; unitId: string | null; docType: string; originalName: string; status: string; verifiedAt: string | null; rejectionReason: string | null; createdAt: string; needsVerification?: boolean; isCurrent?: boolean; archivedAt?: string | null }>;
  assignments: Array<{ id: string; type: "MANAGER" | "AGENT"; user: { id: string; fullName: string; role: string } }>;
  completeness: { score: number; sections: CompletenessSection[]; note: string };
}

export interface PendingRevision {
  id: string;
  status: "DRAFT" | "PENDING_VERIFICATION" | "APPROVED" | "REJECTED" | "DISCARDED";
  changedSections: string[];
  createdAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  moderationNote: string | null;
}

export interface PropertyCan {
  editRevision?: boolean;
  submitRevision?: boolean;
  discardRevision?: boolean;
  manage: boolean;
  review: boolean;
  verifyDocuments: boolean;
  assign: boolean;
  inspect: boolean;
  suspend: boolean;
  transferOwnership: boolean;
  changeLeaseDates?: boolean;
}

export interface PublicListing {
  id: string;
  code: string;
  title: string | null;
  name: string | null;
  propertyType: string;
  propertyTypeLabel: string;
  listingType: string;
  locality: string | null;
  city: string | null;
  state: string | null;
  rentFrom: string | null;
  rentTo: string | null;
  availableCount: number;
  completenessScore: number;
  verificationStatus: string;
  ownerVerified?: boolean;
  coverImageId: string | null;
}

export const imagePath = (imageId: string) => `/files/property-images/${imageId}`;

export function rentRange(from: string | null, to: string | null, money: (v: string) => string): string {
  if (!from) return "Rent not disclosed";
  return to && to !== from ? `${money(from)} – ${money(to)}` : money(from);
}

/**
 * Building → separately rented units: the building has common details, amenities, photos and charges;
 * rent, deposit, amenities and photos belong to each unit (flat / portion / shop / villa).
 */
export function unitPriced(p: { propertyType: string; building?: Record<string, unknown> | null }): boolean {
  if (["APARTMENT", "INDEPENDENT_BUILDING", "COMMERCIAL_COMPLEX"].includes(p.propertyType)) return true;
  return p.propertyType === "VILLA" && p.building?.villaListing === "COMMUNITY";
}

export interface PropertyVideo {
  id: string;
  url: string;
  thumbnailUrl: string | null;
  durationSec: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  unitId: string | null;
  roomId: string | null;
  rejectionReason?: string | null;
  createdAt?: string;
}

export const videoPath = (videoId: string) => `/files/property-videos/${videoId}`;
