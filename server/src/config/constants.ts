/**
 * Central security constants for the SafeRent backend.
 * Keep these in sync with web/src/utils/constants.ts (UI copies are for display only;
 * the values here are the ones that are actually enforced).
 */


export const ALLOWED_EMAIL_DOMAIN = "saferenttechnologies.com";

export const OTP = {
  LENGTH: 6,
  TTL_MS: 5 * 60 * 1000, // 5 minutes
  RESEND_COOLDOWN_MS: 60 * 1000, // 60 seconds
  MAX_VERIFY_ATTEMPTS: 5, // per challenge
  MAX_SENDS_PER_WINDOW: 5, // per user
  SEND_WINDOW_MS: 60 * 60 * 1000, // 1 hour
} as const;

export const SESSION = {
  TTL_MS: 12 * 60 * 60 * 1000, // verified admin session lasts 12 hours
  RECENT_AUTH_MAX_AGE_S: 5 * 60, // sensitive changes require sign-in/re-auth within 5 minutes
} as const;

/** Support queue: a ticket goes to an online SUPPORT agent with a free slot, else it waits in the queue. */
export const SUPPORT_QUEUE = {
  /** Open tickets (OPEN / IN_PROGRESS) one agent handles at a time before new ones queue. */
  AGENT_CAPACITY: 1,
  /** An agent is online while the portal heartbeat (every 30 s, while "Available") is newer than this. */
  ONLINE_WINDOW_MS: 90_000,
} as const;

export const RATE_LIMITS = {
  PHONE_LOGIN: { limit: 10, windowMs: 60 * 60 * 1000 },
  CONSENTS: { limit: 30, windowMs: 60 * 60 * 1000 },
  PASSWORD_RESET_PER_EMAIL: { limit: 3, windowMs: 60 * 60 * 1000 },
  PASSWORD_RESET_PER_IP: { limit: 10, windowMs: 60 * 60 * 1000 },
  EMAIL_CHANGE: { limit: 3, windowMs: 60 * 60 * 1000 },
  PASSWORD_CHANGE: { limit: 5, windowMs: 60 * 60 * 1000 },
  REGISTRATION: { limit: 5, windowMs: 60 * 60 * 1000 },
  SUPPORT_TICKET: { limit: 20, windowMs: 60 * 60 * 1000 },
  UPLOAD: { limit: 60, windowMs: 60 * 60 * 1000 },
  PROPERTY_WRITE: { limit: 300, windowMs: 10 * 60 * 1000 },
  PROPERTY_CREATE: { limit: 30, windowMs: 60 * 60 * 1000 },
  GEOCODE: { limit: 60, windowMs: 60 * 60 * 1000 },
  INVITE_CREATE: { limit: 30, windowMs: 60 * 60 * 1000 },
  INVITE_LOOKUP: { limit: 60, windowMs: 60 * 60 * 1000 },
  /** Landlord: find a tenant by phone / SafeRent ID (invite) and open their tenant report. */
  USER_LOOKUP: { limit: 60, windowMs: 24 * 60 * 60 * 1000 },
  TENANT_REPORT: { limit: 30, windowMs: 24 * 60 * 60 * 1000 },
  REVIEW_SUBMIT: { limit: 10, windowMs: 60 * 60 * 1000 },
  REVIEW_REPORT: { limit: 20, windowMs: 60 * 60 * 1000 },
  REFERRAL_CODE: { limit: 10, windowMs: 24 * 60 * 60 * 1000 },
  REFERRAL_LOOKUP: { limit: 60, windowMs: 60 * 60 * 1000 },
  WALLET_REDEEM: { limit: 10, windowMs: 60 * 60 * 1000 },
  WALLET_TOPUP: { limit: 20, windowMs: 60 * 60 * 1000 },
  BILLING_CHECKOUT: { limit: 30, windowMs: 60 * 60 * 1000 },
  BILLING_QUOTE: { limit: 120, windowMs: 60 * 60 * 1000 },
} as const;

/** Machine-readable reasons returned in error responses (error.reason). The web app maps these to friendly text. */
export const REASONS = {
  UNAUTHENTICATED: "UNAUTHENTICATED",
  NOT_AUTHORIZED: "NOT_AUTHORIZED",
  ACCOUNT_DISABLED: "ACCOUNT_DISABLED",
  ACCOUNT_DELETED: "ACCOUNT_DELETED",
  LEASE_ENDED: "LEASE_ENDED",
  OWNER_NOT_VERIFIED: "OWNER_NOT_VERIFIED",
  OWNERSHIP_PROOF_REQUIRED: "OWNERSHIP_PROOF_REQUIRED",
  ID_TYPE_UNAVAILABLE: "ID_TYPE_UNAVAILABLE",
  INVALID_FILE: "INVALID_FILE",
  NAME_LOCKED: "NAME_LOCKED",
  VIDEO_REQUIRED: "VIDEO_REQUIRED",
  VAULT_NOT_CONFIGURED: "VAULT_NOT_CONFIGURED",
  INVITATION_CLOSED: "INVITATION_CLOSED",
  INVALID_DOMAIN: "INVALID_DOMAIN",
  WRONG_SIGN_IN_METHOD: "WRONG_SIGN_IN_METHOD",
  ACCOUNT_MISMATCH: "ACCOUNT_MISMATCH",
  OTP_INVALID: "OTP_INVALID",
  OTP_EXPIRED: "OTP_EXPIRED",
  OTP_ALREADY_USED: "OTP_ALREADY_USED",
  OTP_TOO_MANY_ATTEMPTS: "OTP_TOO_MANY_ATTEMPTS",
  CHALLENGE_NOT_FOUND: "CHALLENGE_NOT_FOUND",
  RESEND_COOLDOWN: "RESEND_COOLDOWN",
  RATE_LIMITED: "RATE_LIMITED",
  SESSION_REQUIRED: "SESSION_REQUIRED",
  RECENT_LOGIN_REQUIRED: "RECENT_LOGIN_REQUIRED",
  INVALID_INPUT: "INVALID_INPUT",
  EMAIL_IN_USE: "EMAIL_IN_USE",
  EMAIL_DELIVERY_FAILED: "EMAIL_DELIVERY_FAILED",
  REGISTRATION_REQUIRED: "REGISTRATION_REQUIRED",
  ALREADY_REGISTERED: "ALREADY_REGISTERED",
  PERMISSION_DENIED: "PERMISSION_DENIED",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  INVALID_STATE: "INVALID_STATE",
  /** A finished lease must be reviewed before starting / offering a new one. */
  REVIEW_REQUIRED: "REVIEW_REQUIRED",
  FOUNDER_PROTECTED: "FOUNDER_PROTECTED",
  PAYMENTS_NOT_CONFIGURED: "PAYMENTS_NOT_CONFIGURED",
  VERSION_CONFLICT: "VERSION_CONFLICT",
  SERVICE_NOT_CONFIGURED: "SERVICE_NOT_CONFIGURED",
  /** App configuration (Admin → App configuration). */
  MAINTENANCE_MODE: "MAINTENANCE_MODE",
  FEATURE_DISABLED: "FEATURE_DISABLED",
  LOGIN_METHOD_DISABLED: "LOGIN_METHOD_DISABLED",
  /** Billing. PLAN_REQUIRED is always HTTP 402 with details { feature, suggestedPlan, reason }. */
  PLAN_REQUIRED: "PLAN_REQUIRED",
  COUPON_INVALID: "COUPON_INVALID",
  QUOTE_INVALID: "QUOTE_INVALID",
  PAYMENT_FAILED: "PAYMENT_FAILED",
  PAYMENT_PENDING: "PAYMENT_PENDING",
  PAYMENT_NOT_VERIFIED: "PAYMENT_NOT_VERIFIED",
  REFUND_NOT_ALLOWED: "REFUND_NOT_ALLOWED",
  APPLE_TRANSACTION_INVALID: "APPLE_TRANSACTION_INVALID",
  ACCOUNT_DELETION_BLOCKED: "ACCOUNT_DELETION_BLOCKED",
  GOOGLE_PURCHASE_INVALID: "GOOGLE_PURCHASE_INVALID",
} as const;
export type Reason = (typeof REASONS)[keyof typeof REASONS];

export const UPLOADS = {
  MAX_BYTES: 5 * 1024 * 1024,
  IMAGE_TYPES: ["image/jpeg", "image/png", "image/webp"],
  DOCUMENT_TYPES: ["image/jpeg", "image/png", "image/webp", "application/pdf"],
} as const;
