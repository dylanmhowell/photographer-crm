import { relations } from "drizzle-orm";
import {
  boolean,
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

// --- Better Auth tables ---

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
    withTimezone: true,
  }),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// --- App domain ---

export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** Neon Auth user id (neon_auth.user) */
  ownerUserId: text("owner_user_id").notNull(),
  timezone: text("timezone").notNull().default("America/Denver"),
  businessName: text("business_name"),
  /** Studio contact email (SignWell counter-signer + client-facing contact) */
  contactEmail: text("contact_email"),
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const packages = pgTable("packages", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  /** wedding | portrait | other — for filtering, not payment logic */
  category: text("category").notNull().default("other"),
  /** Default package total in cents */
  priceCents: integer("price_cents").notNull(),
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
});

export const clients = pgTable("clients", {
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
});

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
    title: text("title").notNull(),
    status: jobStatusEnum("status").notNull().default("lead"),
    eventDate: timestamp("event_date", { withTimezone: true }).notNull(),
    /** Snapshot of package pricing at booking time */
    packageTotalCents: integer("package_total_cents").notNull(),
    paymentSchedule: jsonb("payment_schedule").$type<PaymentSchedule>().notNull(),
    automations: jsonb("automations").$type<PackageAutomations>().notNull(),
    /** Public client portal token */
    clientToken: text("client_token").notNull(),
    contractBody: text("contract_body"),
    clientSignedAt: timestamp("client_signed_at", { withTimezone: true }),
    clientSignatureName: text("client_signature_name"),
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
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("jobs_client_token_idx").on(t.clientToken)],
);

export const payments = pgTable("payments", {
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
  dueAt: timestamp("due_at", { withTimezone: true }),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  provider: text("provider").notNull().default("paypal"),
  providerOrderId: text("provider_order_id"),
  providerCaptureId: text("provider_capture_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const emailLog = pgTable("email_log", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  jobId: text("job_id").references(() => jobs.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  toEmail: text("to_email").notNull(),
  subject: text("subject").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
});

export const workspacesRelations = relations(workspaces, ({ many }) => ({
  packages: many(packages),
  clients: many(clients),
  jobs: many(jobs),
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
  payments: many(payments),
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
