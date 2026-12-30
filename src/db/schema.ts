import { relations } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/** How a package collects money. Copied onto each job at creation. */
export type PaymentSchedule =
  | { mode: "pay_in_full" }
  | {
      mode: "retainer_then_final";
      /** fixed = cents; percent = 0–100 of package total */
      retainerType: "fixed" | "percent";
      retainerValue: number;
      /** Days before event date that the remaining balance is due */
      finalDueDaysBefore: number;
    };

export type PackageAutomations = {
  /** Days before event to send questionnaire; null = off */
  questionnaireDaysBefore: number | null;
  /** Days before final due date to email a reminder */
  finalReminderDaysBeforeDue: number;
};

export type TaxCategory = "service" | "item" | "exempt";

export type TaxReportPeriod = "monthly" | "quarterly" | "yearly";

export type TaxReportBasis = "event_date" | "payment_date";

export type TaxPreset = {
  id: string;
  name: string;
  /** Thousandths of a percent (e.g. 6000 = 6%, 6875 = 6.875%) */
  serviceRateMilliPct: number;
  /** Thousandths of a percent (e.g. 6000 = 6%, 6875 = 6.875%) */
  itemRateMilliPct: number;
};

export type JobTaxLineItem = {
  id?: string;
  name: string;
  kind: "package" | "addon";
  subtotalCents: number;
  taxCategory: TaxCategory;
  /** Effective tax rate applied to this line in thousandths of a percent */
  appliedRateMilliPct: number;
  taxCents: number;
  /** True when a per-item custom rate override was explicitly set */
  isOverride?: boolean;
};

export type JobTaxSnapshot = {
  label: string;
  jurisdiction: string | null;
  presetId: string | null;
  exempt: boolean;
  serviceRateMilliPct: number;
  itemRateMilliPct: number;
  /** Itemized tax lines once package/selection is known */
  lines?: JobTaxLineItem[];
};

export type ProposalPackageOption = {
  id: string;
  name: string;
  description?: string;
  priceCents: number;
  badge?: string;
  taxCategory?: TaxCategory;
  taxRateOverrideMilliPct?: number | null;
};

export type ProposalAddonOption = {
  id: string;
  name: string;
  description?: string;
  priceCents: number;
  taxCategory?: TaxCategory;
  taxRateOverrideMilliPct?: number | null;
};

export type ProposalSnapshot = {
  templateName: string;
  intro: string | null;
  packageSectionTitle: string;
  addonsSectionTitle: string;
  options: ProposalPackageOption[];
  addons: ProposalAddonOption[];
  contractTemplate: string;
  questionnaireTemplate?: {
    id: string;
    label: string;
    type: "text" | "textarea" | "select";
    options?: string[];
  }[];
};

export type ProposalSelection = {
  packageOptionId: string;
  packageName: string;
  packagePriceCents: number;
  packageTaxCategory?: TaxCategory;
  packageTaxRateOverrideMilliPct?: number | null;
  addons: {
    id: string;
    name: string;
    priceCents: number;
    taxCategory?: TaxCategory;
    taxRateOverrideMilliPct?: number | null;
  }[];
  confirmedAt: string;
};

export type ProposalEventType =
  | "proposal_viewed"
  | "contract_viewed"
  | "sign_fallback_opened"
  | "signwell_started"
  | "contract_signed"
  | "paypal_started"
  | "payment_completed"
  | "questionnaire_submitted"
  | "email_sent"
  | "email_delivered"
  | "email_opened"
  | "email_clicked"
  | "email_bounced"
  | "call_invite_sent"
  | "call_booked"
  | "session_booked";

export type DayKey = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";

export type DayAvailabilityRule =
  | { mode: "unavailable" }
  | { mode: "by_request"; note?: string }
  | { mode: "fixed"; startTime: string; endTime: string }
  | { mode: "sunset" };

export type WeeklyAvailability = Record<DayKey, DayAvailabilityRule>;

export type ExternalIcalFeed = {
  id: string;
  label: string;
  /** Legacy plaintext URL (supported transparently on read) */
  url?: string;
  /** AES-256-GCM encrypted iCal URL */
  urlEnc?: string;
  /** Non-sensitive hostname label for UI display */
  host?: string;
};

export type SecurityEventType =
  | "sign_in_success"
  | "sign_in_failed"
  | "account_created"
  | "password_changed"
  | "password_change_failed"
  | "password_reset"
  | "session_revoked"
  | "other_sessions_revoked"
  | "mfa_verified"
  | "mfa_failed"
  | "mfa_enabled"
  | "mfa_disabled"
  | "mfa_recovery_used"
  | "mfa_recovery_regenerated"
  | "token_rotated"
  | "google_connected"
  | "google_disconnected";

export type CallSlotOffer = {
  id: string;
  /** ISO 8601 UTC start timestamp */
  startsAt: string;
  /** ISO 8601 UTC end timestamp */
  endsAt: string;
};

export const jobStatusEnum = pgEnum("job_status", [
  "lead",
  "proposal",
  "contract_signed",
  "booked",
  "completed",
  "cancelled",
]);

export const paymentKindEnum = pgEnum("payment_kind", [
  "booking",
  "retainer",
  "final",
]);

export const paymentStatusEnum = pgEnum("payment_status", [
  "pending",
  "completed",
  "failed",
  "refunded",
]);

export const messageChannelEnum = pgEnum("message_channel", ["email", "sms"]);

export const messageTriggerEnum = pgEnum("message_trigger", [
  "questionnaire",
  "final_payment_reminder",
  "gallery_ready",
  "before_event",
  "after_event",
  "manual",
  "inquiry_reply",
]);

export const inquiryStatusEnum = pgEnum("inquiry_status", [
  "new",
  "replied",
  "call_booked",
  "booked",
  "lost",
  "spam",
]);

/** Snapshot of how the requested event date looked against the calendar when checked. */
export type InquiryDateCheck = {
  status: "available" | "booked" | "conflict" | "tentative" | "unknown";
  /** Human-readable reasons (job titles, calendar sources) for the photographer only */
  details: string[];
  checkedAt: string;
};

export const bookingKindEnum = pgEnum("booking_kind", [
  "call",
  "portrait",
  "other",
]);

export const bookingStatusEnum = pgEnum("booking_status", [
  "confirmed",
  "requested",
  "cancelled",
]);

// --- App domain ---

export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    /** Neon Auth user id (neon_auth.user) */
    ownerUserId: text("owner_user_id").notNull(),
  timezone: text("timezone").notNull().default("America/Denver"),
  /** Display studio name (e.g. "Dylan M Howell Photography") */
  businessName: text("business_name"),
  /** Legal entity name for contracts (e.g. "Dylan M Howell Photography, LLC") */
  legalName: text("legal_name"),
  /** Lead photographer's name (used in templates and contract signatures) */
  photographerName: text("photographer_name"),
  /** Studio contact email (SignWell counter-signer + client-facing contact) */
  contactEmail: text("contact_email"),
  /** Studio contact phone number */
  contactPhone: text("contact_phone"),
  /** Studio public website URL */
  websiteUrl: text("website_url"),
  /** Studio mailing / business address */
  studioAddress: text("studio_address"),
  /** Studio Instagram handle (e.g. "@dylanmhowell") */
  instagramHandle: text("instagram_handle"),
  /** Public URL to studio logo (client portal + emails) */
  brandLogoUrl: text("brand_logo_url"),
  /** Hex accent, e.g. #0f766e — buttons/links on client-facing surfaces */
  brandAccentColor: text("brand_accent_color"),
  /** Hex page background for client portal; null = product default */
  brandBackgroundColor: text("brand_background_color"),
  /** Curated heading font id from brand catalog; null = product default */
  brandHeadingFont: text("brand_heading_font"),
  /** Curated body font id from brand catalog; null = product default */
  brandBodyFont: text("brand_body_font"),
  paypalClientId: text("paypal_client_id"),
  /** Encrypted or env-backed in production; stored for multi-workspace later */
  paypalMode: text("paypal_mode").notNull().default("sandbox"),
  defaultContractBody: text("default_contract_body"),
  /** Preferred external gallery provider id (e.g. "pic-time", "pixieset", "other") */
  defaultGalleryProvider: text("default_gallery_provider"),
  /** City/region label for sunset portrait scheduling (e.g. "Denver, CO") */
  locationLabel: text("location_label"),
  /** Studio latitude for NOAA sunset calculation */
  latitude: doublePrecision("latitude"),
  /** Studio longitude for NOAA sunset calculation */
  longitude: doublePrecision("longitude"),
  /** Connected Google Calendar account email (when OAuth is linked) */
  googleCalendarAccountEmail: text("google_calendar_account_email"),
  /** AES-256-GCM encrypted Google OAuth refresh token */
  googleCalendarRefreshTokenEnc: text("google_calendar_refresh_token_enc"),
  /** Google Calendar IDs checked for busy conflicts (default: ["primary"]) */
  googleCalendarSelectedIds: jsonb("google_calendar_selected_ids").$type<string[]>(),
  /** Google Calendar ID where confirmed bookings are written (default: "primary") */
  googleCalendarWriteId: text("google_calendar_write_id"),
  /** Optional read-only private iCal (.ics) URLs (Google Calendar, iCloud, Outlook) */
  externalIcalUrls: jsonb("external_ical_urls").$type<ExternalIcalFeed[]>(),
  /** Client-facing tax label (e.g. "Sales tax", "GST", "VAT") */
  taxLabel: text("tax_label").notNull().default("Sales tax"),
  /** Default service tax rate in thousandths of a percent (6000 = 6%) */
  defaultServiceTaxRateMilliPct: integer("default_service_tax_rate_milli_pct")
    .notNull()
    .default(0),
  /** Default item/deliverable tax rate in thousandths of a percent (6000 = 6%) */
  defaultItemTaxRateMilliPct: integer("default_item_tax_rate_milli_pct")
    .notNull()
    .default(0),
  /** Reusable named tax presets (e.g. Idaho 6%, Oregon 0%) */
  taxPresets: jsonb("tax_presets").$type<TaxPreset[]>().notNull().default([]),
  /** Default filing period shown in Sales Tax reports */
  taxReportPeriod: text("tax_report_period")
    .$type<TaxReportPeriod>()
    .notNull()
    .default("quarterly"),
  /** Default reporting basis for Sales Tax reports ("event_date" or "payment_date") */
  taxReportBasis: text("tax_report_basis")
    .$type<TaxReportBasis>()
    .notNull()
    .default("event_date"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("workspaces_owner_user_id_idx").on(t.ownerUserId)],
);

export const packages = pgTable(
  "packages",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    /** wedding | portrait | other — for filtering, not payment logic */
    category: text("category").notNull().default("other"),
    /** Default package total in cents (pre-tax subtotal) */
    priceCents: integer("price_cents").notNull(),
    /** Tax category: service | item | exempt */
    taxCategory: text("tax_category")
      .$type<TaxCategory>()
      .notNull()
      .default("service"),
    /** Optional workspace tax preset id (null = workspace default rates) */
    taxPresetId: text("tax_preset_id"),
    /** Optional package-specific rate override in thousandths of a percent */
    taxRateOverrideMilliPct: integer("tax_rate_override_milli_pct"),
    paymentSchedule: jsonb("payment_schedule").$type<PaymentSchedule>().notNull(),
    automations: jsonb("automations").$type<PackageAutomations>().notNull(),
    contractBody: text("contract_body"),
    questionnaireTemplate: jsonb("questionnaire_template").$type<
      { id: string; label: string; type: "text" | "textarea" | "select"; options?: string[] }[]
    >(),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("packages_workspace_sort_idx").on(t.workspaceId, t.sortOrder)],
);

export const proposalTemplates = pgTable(
  "proposal_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    intro: text("intro"),
    packageSectionTitle: text("package_section_title")
      .notNull()
      .default("Choose your package"),
    addonsSectionTitle: text("addons_section_title")
      .notNull()
      .default("Optional add-ons"),
    options: jsonb("options").$type<ProposalPackageOption[]>().notNull(),
    addons: jsonb("addons").$type<ProposalAddonOption[]>().notNull().default([]),
    /** Optional workspace tax preset id (null = workspace default rates; "__exempt__" = tax-exempt) */
    taxPresetId: text("tax_preset_id"),
    paymentSchedule: jsonb("payment_schedule").$type<PaymentSchedule>().notNull(),
    automations: jsonb("automations").$type<PackageAutomations>().notNull(),
    contractBody: text("contract_body"),
    questionnaireTemplate: jsonb("questionnaire_template").$type<
      { id: string; label: string; type: "text" | "textarea" | "select"; options?: string[] }[]
    >(),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("proposal_templates_workspace_sort_idx").on(t.workspaceId, t.sortOrder)],
);

export const clients = pgTable(
  "clients",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    secondaryName: text("secondary_name"),
    secondaryEmail: text("secondary_email"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("clients_workspace_updated_at_idx").on(t.workspaceId, t.updatedAt),
    index("clients_workspace_email_idx").on(t.workspaceId, t.email),
  ],
);

export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    packageId: text("package_id").references(() => packages.id, {
      onDelete: "set null",
    }),
    proposalTemplateId: text("proposal_template_id").references(
      () => proposalTemplates.id,
      { onDelete: "set null" },
    ),
    /** Frozen copy of the proposal template options/add-ons sent to the client */
    proposalSnapshot: jsonb("proposal_snapshot").$type<ProposalSnapshot>(),
    /** Client's confirmed package + optional add-ons from the proposal picker */
    proposalSelection: jsonb("proposal_selection").$type<ProposalSelection>(),
    title: text("title").notNull(),
    status: jobStatusEnum("status").notNull().default("lead"),
    eventDate: timestamp("event_date", { withTimezone: true }).notNull(),
    /** Snapshot of final grand total (subtotal + tax) at booking time */
    packageTotalCents: integer("package_total_cents").notNull(),
    /** Pre-tax subtotal in cents */
    subtotalCents: integer("subtotal_cents").notNull().default(0),
    /** Total sales tax in cents */
    taxCents: integer("tax_cents").notNull().default(0),
    /** Frozen tax configuration and line-item breakdown for this job */
    taxSnapshot: jsonb("tax_snapshot").$type<JobTaxSnapshot>(),
    paymentSchedule: jsonb("payment_schedule").$type<PaymentSchedule>().notNull(),
    automations: jsonb("automations").$type<PackageAutomations>().notNull(),
    /** Public client portal token */
    clientToken: text("client_token").notNull(),
    /** Optional expiration timestamp for the public client portal link (auto-set after completion) */
    clientTokenExpiresAt: timestamp("client_token_expires_at", {
      withTimezone: true,
    }),
    /** Client proposal engagement summary (excludes studio owner previews & bots) */
    proposalFirstViewedAt: timestamp("proposal_first_viewed_at", {
      withTimezone: true,
    }),
    proposalLastViewedAt: timestamp("proposal_last_viewed_at", {
      withTimezone: true,
    }),
    proposalViewCount: integer("proposal_view_count").notNull().default(0),
    contractBody: text("contract_body"),
    clientSignedAt: timestamp("client_signed_at", { withTimezone: true }),
    clientSignatureName: text("client_signature_name"),
    /** Audit metadata for typed-name signatures */
    clientSignatureIp: text("client_signature_ip"),
    clientSignatureUserAgent: text("client_signature_user_agent"),
    clientSignatureContractHash: text("client_signature_contract_hash"),
    photographerSignedAt: timestamp("photographer_signed_at", {
      withTimezone: true,
    }),
    photographerSignatureName: text("photographer_signature_name"),
    /** SignWell document id when e-sign is used */
    signwellDocumentId: text("signwell_document_id"),
    /** SignWell status snapshot (e.g. Pending, Completed) */
    signwellStatus: text("signwell_status"),
    questionnaireSentAt: timestamp("questionnaire_sent_at", { withTimezone: true }),
    questionnaireCompletedAt: timestamp("questionnaire_completed_at", {
      withTimezone: true,
    }),
    questionnaireAnswers: jsonb("questionnaire_answers").$type<
      Record<string, string>
    >(),
    finalReminderSentAt: timestamp("final_reminder_sent_at", {
      withTimezone: true,
    }),
    /** Final image gallery delivery fields (provider-agnostic: Pic-Time, Pixieset, etc.) */
    galleryProvider: text("gallery_provider"),
    galleryUrl: text("gallery_url"),
    galleryPassword: text("gallery_password"),
    galleryDownloadPin: text("gallery_download_pin"),
    galleryCoverImageUrl: text("gallery_cover_image_url"),
    galleryMessage: text("gallery_message"),
    galleryExpiresAt: timestamp("gallery_expires_at", { withTimezone: true }),
    galleryRequireFullPayment: boolean("gallery_require_full_payment")
      .notNull()
      .default(false),
    gallerySharedAt: timestamp("gallery_shared_at", { withTimezone: true }),
    galleryViewedAt: timestamp("gallery_viewed_at", { withTimezone: true }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("jobs_client_token_idx").on(t.clientToken),
    index("jobs_workspace_event_date_idx").on(t.workspaceId, t.eventDate),
    index("jobs_workspace_status_idx").on(t.workspaceId, t.status),
    index("jobs_client_id_idx").on(t.clientId),
    index("jobs_signwell_document_id_idx").on(t.signwellDocumentId),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    kind: paymentKindEnum("kind").notNull(),
    status: paymentStatusEnum("status").notNull().default("pending"),
    amountCents: integer("amount_cents").notNull(),
    /** Pre-tax portion of this payment in cents */
    subtotalCents: integer("subtotal_cents").notNull().default(0),
    /** Tax portion of this payment in cents */
    taxCents: integer("tax_cents").notNull().default(0),
    dueAt: timestamp("due_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    provider: text("provider").notNull().default("paypal"),
    providerOrderId: text("provider_order_id"),
    providerCaptureId: text("provider_capture_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("payments_job_id_idx").on(t.jobId),
    index("payments_workspace_status_idx").on(t.workspaceId, t.status),
  ],
);

export const emailLog = pgTable(
  "email_log",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    jobId: text("job_id").references(() => jobs.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    toEmail: text("to_email").notNull(),
    subject: text("subject").notNull(),
    provider: text("provider").notNull().default("resend"),
    /** Provider message id (e.g. Resend email_id) for matching webhook events */
    providerMessageId: text("provider_message_id"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    openCount: integer("open_count").notNull().default(0),
    firstClickedAt: timestamp("first_clicked_at", { withTimezone: true }),
    lastClickedAt: timestamp("last_clicked_at", { withTimezone: true }),
    clickCount: integer("click_count").notNull().default(0),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("email_log_provider_message_id_idx").on(t.providerMessageId),
    index("email_log_job_id_sent_at_idx").on(t.jobId, t.sentAt),
    index("email_log_workspace_job_sent_at_idx").on(t.workspaceId, t.jobId, t.sentAt),
  ],
);

export const proposalEvents = pgTable(
  "proposal_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    emailLogId: text("email_log_id").references(() => emailLog.id, {
      onDelete: "set null",
    }),
    type: text("type").$type<ProposalEventType>().notNull(),
    /** Optional upstream event id (e.g. Resend svix-id) for idempotent webhook ingestion */
    providerEventId: text("provider_event_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("proposal_events_job_id_created_at_idx").on(t.jobId, t.createdAt),
    uniqueIndex("proposal_events_provider_event_id_idx").on(t.providerEventId),
  ],
);

export const messageTemplates = pgTable(
  "message_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Stable key for built-in automation templates (e.g. "questionnaire:email"); null for custom templates */
    systemKey: text("system_key"),
    name: text("name").notNull(),
    channel: messageChannelEnum("channel").notNull(),
    trigger: messageTriggerEnum("trigger").notNull(),
    /** Days before or after eventDate for before_event / after_event triggers */
    offsetDays: integer("offset_days"),
    /** Subject line for email templates; null for SMS */
    subject: text("subject"),
    /** Message body supporting {{mergeFields}} */
    body: text("body").notNull(),
    /** Optional client portal CTA button label for email templates */
    ctaLabel: text("cta_label"),
    enabled: boolean("enabled").notNull().default(true),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("message_templates_workspace_system_key_idx").on(
      t.workspaceId,
      t.systemKey,
    ),
  ],
);

export type MessageTemplate = typeof messageTemplates.$inferSelect;
export type MessageChannel = MessageTemplate["channel"];
export type MessageTrigger = MessageTemplate["trigger"];

export const bookingTypes = pgTable(
  "booking_types",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    kind: bookingKindEnum("kind").notNull().default("call"),
    description: text("description"),
    durationMinutes: integer("duration_minutes").notNull().default(30),
    slotIntervalMinutes: integer("slot_interval_minutes").notNull().default(30),
    bufferBeforeMinutes: integer("buffer_before_minutes").notNull().default(0),
    bufferAfterMinutes: integer("buffer_after_minutes").notNull().default(15),
    minNoticeHours: integer("min_notice_hours").notNull().default(12),
    maxAdvanceDays: integer("max_advance_days").notNull().default(60),
    /** fixed = standard clock hours; sunset = dynamic window anchored to local sunset */
    scheduleMode: text("schedule_mode").$type<"fixed" | "sunset">().notNull().default("fixed"),
    /** Minutes before sunset that the available window begins (e.g. 90) */
    sunsetOffsetStartMinutes: integer("sunset_offset_start_minutes").notNull().default(90),
    /** Minutes before sunset that the available window ends (0 = at sunset) */
    sunsetOffsetEndMinutes: integer("sunset_offset_end_minutes").notNull().default(0),
    /** Round sunset-derived start/end times to nearest N minutes (default 15) */
    sunsetRoundMinutes: integer("sunset_round_minutes").notNull().default(15),
    weeklySchedule: jsonb("weekly_schedule").$type<WeeklyAvailability>().notNull(),
    /** Optional package to auto-create a job + contract + payment portal upon portrait booking */
    packageId: text("package_id").references(() => packages.id, {
      onDelete: "set null",
    }),
    locationText: text("location_text"),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("booking_types_workspace_slug_idx").on(t.workspaceId, t.slug)],
);

export const bookings = pgTable(
  "bookings",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    bookingTypeId: text("booking_type_id").references(() => bookingTypes.id, {
      onDelete: "set null",
    }),
    jobId: text("job_id").references(() => jobs.id, { onDelete: "set null" }),
    clientId: text("client_id").references(() => clients.id, { onDelete: "set null" }),
    status: bookingStatusEnum("status").notNull().default("confirmed"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    clientName: text("client_name").notNull(),
    clientEmail: text("client_email").notNull(),
    clientPhone: text("client_phone"),
    notes: text("notes"),
    /** Free-form preferred time text when booking a "By request" day */
    requestedDateLabel: text("requested_date_label"),
    /** Google Calendar event id when synced via OAuth */
    googleEventId: text("google_event_id"),
    cancelToken: text("cancel_token").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bookings_cancel_token_idx").on(t.cancelToken),
    index("bookings_workspace_starts_at_idx").on(t.workspaceId, t.startsAt),
    index("bookings_workspace_status_starts_at_idx").on(t.workspaceId, t.status, t.startsAt),
    index("bookings_job_id_idx").on(t.jobId),
  ],
);

export const inquiries = pgTable(
  "inquiries",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    clientId: text("client_id").references(() => clients.id, { onDelete: "set null" }),
    /** Job created from this inquiry (proposal → booked drives conversion reporting) */
    jobId: text("job_id").references(() => jobs.id, { onDelete: "set null" }),
    status: inquiryStatusEnum("status").notNull().default("new"),
    /** Normalized lead source key (see INQUIRY_SOURCES) */
    source: text("source").notNull().default("website"),
    /** Raw "how did you hear" answer, UTM campaign, or referrer */
    sourceDetail: text("source_detail"),
    /** website_form | manual */
    intakeMethod: text("intake_method").notNull().default("website_form"),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    eventType: text("event_type"),
    /** Requested event date (YYYY-MM-DD) when the form provided a parseable date */
    eventDate: text("event_date"),
    /** Original free-text date answer (e.g. "Fall 2027") */
    eventDateText: text("event_date_text"),
    location: text("location"),
    message: text("message"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    referrer: text("referrer"),
    landingPage: text("landing_page"),
    dateCheck: jsonb("date_check").$type<InquiryDateCheck>(),
    /** Draft reply prepared for review (tokens {{callTimes}} / {{callLink}} are filled at send) */
    draftTemplateId: text("draft_template_id"),
    draftSubject: text("draft_subject"),
    draftBody: text("draft_body"),
    draftSmsBody: text("draft_sms_body"),
    draftSlots: jsonb("draft_slots").$type<CallSlotOffer[]>(),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    /** Final text message (links filled in) queued or sent as the follow-up */
    smsBody: text("sms_body"),
    smsFollowUpDueAt: timestamp("sms_follow_up_due_at", { withTimezone: true }),
    smsFollowUpSentAt: timestamp("sms_follow_up_sent_at", { withTimezone: true }),
    callBookedAt: timestamp("call_booked_at", { withTimezone: true }),
    bookedAt: timestamp("booked_at", { withTimezone: true }),
    lostReason: text("lost_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("inquiries_workspace_created_at_idx").on(t.workspaceId, t.createdAt),
    index("inquiries_workspace_status_created_at_idx").on(t.workspaceId, t.status, t.createdAt),
    index("inquiries_job_id_idx").on(t.jobId),
    index("inquiries_sms_follow_up_due_idx").on(t.smsFollowUpDueAt),
  ],
);

export type Inquiry = typeof inquiries.$inferSelect;
export type InquiryStatus = Inquiry["status"];

export const callSlotInvites = pgTable(
  "call_slot_invites",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    jobId: text("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    inquiryId: text("inquiry_id").references(() => inquiries.id, { onDelete: "cascade" }),
    bookingTypeId: text("booking_type_id").references(() => bookingTypes.id, {
      onDelete: "set null",
    }),
    token: text("token").notNull(),
    title: text("title").notNull(),
    message: text("message"),
    slots: jsonb("slots").$type<CallSlotOffer[]>().notNull(),
    selectedSlotId: text("selected_slot_id"),
    bookingId: text("booking_id").references(() => bookings.id, {
      onDelete: "set null",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("call_slot_invites_token_idx").on(t.token),
    index("call_slot_invites_job_id_idx").on(t.jobId, t.createdAt),
    index("call_slot_invites_inquiry_id_idx").on(t.inquiryId, t.createdAt),
  ],
);

export type BookingType = typeof bookingTypes.$inferSelect;

export const userMfa = pgTable("user_mfa", {
  /** Neon Auth user id (neon_auth.user) */
  userId: text("user_id").primaryKey(),
  /** AES-256-GCM encrypted Base32 TOTP secret */
  totpSecretEnc: text("totp_secret_enc").notNull(),
  /** Null while setup is pending first code verification */
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  /** Last accepted 30-second TOTP counter step (prevents code replay) */
  lastUsedStep: integer("last_used_step"),
  /** Incremented on enable/disable/reset to invalidate prior MFA session cookies */
  mfaVersion: integer("mfa_version").notNull().default(1),
  /** Salted SHA-256 hashes of remaining single-use recovery codes */
  recoveryCodeHashes: jsonb("recovery_code_hashes")
    .$type<string[]>()
    .notNull()
    .default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const securityEvents = pgTable(
  "security_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    userId: text("user_id"),
    type: text("type").$type<SecurityEventType>().notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("security_events_workspace_created_at_idx").on(t.workspaceId, t.createdAt),
    index("security_events_user_type_created_at_idx").on(
      t.userId,
      t.type,
      t.createdAt,
    ),
  ],
);

export const workspacesRelations = relations(workspaces, ({ many }) => ({
  packages: many(packages),
  proposalTemplates: many(proposalTemplates),
  clients: many(clients),
  jobs: many(jobs),
  messageTemplates: many(messageTemplates),
  emailLogs: many(emailLog),
  proposalEvents: many(proposalEvents),
  bookingTypes: many(bookingTypes),
  bookings: many(bookings),
  callSlotInvites: many(callSlotInvites),
  inquiries: many(inquiries),
}));

export const inquiriesRelations = relations(inquiries, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [inquiries.workspaceId],
    references: [workspaces.id],
  }),
  client: one(clients, {
    fields: [inquiries.clientId],
    references: [clients.id],
  }),
  job: one(jobs, {
    fields: [inquiries.jobId],
    references: [jobs.id],
  }),
  callSlotInvites: many(callSlotInvites),
}));

export const proposalTemplatesRelations = relations(
  proposalTemplates,
  ({ one, many }) => ({
    workspace: one(workspaces, {
      fields: [proposalTemplates.workspaceId],
      references: [workspaces.id],
    }),
    jobs: many(jobs),
  }),
);

export const messageTemplatesRelations = relations(messageTemplates, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [messageTemplates.workspaceId],
    references: [workspaces.id],
  }),
}));

export const packagesRelations = relations(packages, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [packages.workspaceId],
    references: [workspaces.id],
  }),
  jobs: many(jobs),
}));

export const clientsRelations = relations(clients, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [clients.workspaceId],
    references: [workspaces.id],
  }),
  jobs: many(jobs),
  inquiries: many(inquiries),
}));

export const jobsRelations = relations(jobs, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [jobs.workspaceId],
    references: [workspaces.id],
  }),
  client: one(clients, {
    fields: [jobs.clientId],
    references: [clients.id],
  }),
  package: one(packages, {
    fields: [jobs.packageId],
    references: [packages.id],
  }),
  proposalTemplate: one(proposalTemplates, {
    fields: [jobs.proposalTemplateId],
    references: [proposalTemplates.id],
  }),
  payments: many(payments),
  emailLogs: many(emailLog),
  proposalEvents: many(proposalEvents),
  bookings: many(bookings),
  callSlotInvites: many(callSlotInvites),
  inquiries: many(inquiries),
}));

export const bookingTypesRelations = relations(bookingTypes, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [bookingTypes.workspaceId],
    references: [workspaces.id],
  }),
  package: one(packages, {
    fields: [bookingTypes.packageId],
    references: [packages.id],
  }),
  bookings: many(bookings),
  callSlotInvites: many(callSlotInvites),
}));

export const bookingsRelations = relations(bookings, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [bookings.workspaceId],
    references: [workspaces.id],
  }),
  bookingType: one(bookingTypes, {
    fields: [bookings.bookingTypeId],
    references: [bookingTypes.id],
  }),
  job: one(jobs, {
    fields: [bookings.jobId],
    references: [jobs.id],
  }),
  client: one(clients, {
    fields: [bookings.clientId],
    references: [clients.id],
  }),
}));

export const callSlotInvitesRelations = relations(callSlotInvites, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [callSlotInvites.workspaceId],
    references: [workspaces.id],
  }),
  job: one(jobs, {
    fields: [callSlotInvites.jobId],
    references: [jobs.id],
  }),
  inquiry: one(inquiries, {
    fields: [callSlotInvites.inquiryId],
    references: [inquiries.id],
  }),
  bookingType: one(bookingTypes, {
    fields: [callSlotInvites.bookingTypeId],
    references: [bookingTypes.id],
  }),
  booking: one(bookings, {
    fields: [callSlotInvites.bookingId],
    references: [bookings.id],
  }),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  job: one(jobs, {
    fields: [payments.jobId],
    references: [jobs.id],
  }),
  workspace: one(workspaces, {
    fields: [payments.workspaceId],
    references: [workspaces.id],
  }),
}));

export const emailLogRelations = relations(emailLog, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [emailLog.workspaceId],
    references: [workspaces.id],
  }),
  job: one(jobs, {
    fields: [emailLog.jobId],
    references: [jobs.id],
  }),
  proposalEvents: many(proposalEvents),
}));

export const proposalEventsRelations = relations(proposalEvents, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [proposalEvents.workspaceId],
    references: [workspaces.id],
  }),
  job: one(jobs, {
    fields: [proposalEvents.jobId],
    references: [jobs.id],
  }),
  emailLog: one(emailLog, {
    fields: [proposalEvents.emailLogId],
    references: [emailLog.id],
  }),
}));
