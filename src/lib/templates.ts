import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db";
import {
  messageTemplates,
  type MessageChannel,
  type MessageTemplate,
  type MessageTrigger,
} from "../db/schema";
import {
  brandedPortalLink,
  wrapBrandedEmailHtml,
  type ResolvedBrand,
} from "./brand";
import { createId } from "./id";
import { formatCents } from "./money";
import { balanceDueCents } from "./payments-schedule";
import { escapeHtml } from "./security";
import {
  buildStudioMergeVars,
  resolveStudioName,
  type WorkspaceStudioInfo,
} from "./studio";

export type TemplateVarKey =
  | "clientName"
  | "clientFirstName"
  | "studioName"
  | "businessName"
  | "legalName"
  | "photographerName"
  | "studioEmail"
  | "studioPhone"
  | "studioWebsite"
  | "studioAddress"
  | "studioInstagram"
  | "jobTitle"
  | "packageName"
  | "eventDate"
  | "portalUrl"
  | "paymentAmount"
  | "paymentDueDate"
  | "balanceDue"
  | "packageTotal"
  | "galleryUrl"
  | "galleryProvider"
  | "galleryPassword"
  | "galleryDownloadPin"
  | "galleryExpiresAt"
  | "galleryMessage"
  | "eventType"
  | "availabilityNote"
  | "callTimes"
  | "callLink";

export type TemplateVars = Record<TemplateVarKey, string>;

export type MergeFieldMeta = {
  key: TemplateVarKey;
  token: string;
  label: string;
  example: string;
};

export const TEMPLATE_MERGE_FIELDS: readonly MergeFieldMeta[] = [
  {
    key: "clientName",
    token: "{{clientName}}",
    label: "Client name",
    example: "Alex Rivera",
  },
  {
    key: "clientFirstName",
    token: "{{clientFirstName}}",
    label: "First name",
    example: "Alex",
  },
  {
    key: "studioName",
    token: "{{studioName}}",
    label: "Studio name",
    example: "Dylan M Howell Photography",
  },
  {
    key: "legalName",
    token: "{{legalName}}",
    label: "Legal name",
    example: "Dylan M Howell Photography, LLC",
  },
  {
    key: "photographerName",
    token: "{{photographerName}}",
    label: "Photographer name",
    example: "Dylan Howell",
  },
  {
    key: "studioEmail",
    token: "{{studioEmail}}",
    label: "Studio email",
    example: "hello@yourstudio.com",
  },
  {
    key: "studioPhone",
    token: "{{studioPhone}}",
    label: "Studio phone",
    example: "(555) 123-4567",
  },
  {
    key: "studioWebsite",
    token: "{{studioWebsite}}",
    label: "Studio website",
    example: "https://yourstudio.com",
  },
  {
    key: "studioAddress",
    token: "{{studioAddress}}",
    label: "Studio address",
    example: "123 Main St, Denver, CO 80202",
  },
  {
    key: "studioInstagram",
    token: "{{studioInstagram}}",
    label: "Instagram",
    example: "@yourstudio",
  },
  {
    key: "jobTitle",
    token: "{{jobTitle}}",
    label: "Job title",
    example: "Wedding Photography — Alex Rivera",
  },
  {
    key: "packageName",
    token: "{{packageName}}",
    label: "Package name",
    example: "Wedding Photography",
  },
  {
    key: "eventDate",
    token: "{{eventDate}}",
    label: "Event date",
    example: "Saturday, October 17, 2026",
  },
  {
    key: "portalUrl",
    token: "{{portalUrl}}",
    label: "Portal link",
    example: "https://studio.example/c/sample-portal",
  },
  {
    key: "paymentAmount",
    token: "{{paymentAmount}}",
    label: "Payment amount",
    example: "$3,000.00",
  },
  {
    key: "paymentDueDate",
    token: "{{paymentDueDate}}",
    label: "Payment due date",
    example: "September 17, 2026",
  },
  {
    key: "balanceDue",
    token: "{{balanceDue}}",
    label: "Balance due",
    example: "$3,000.00",
  },
  {
    key: "packageTotal",
    token: "{{packageTotal}}",
    label: "Package total",
    example: "$4,500.00",
  },
  {
    key: "galleryUrl",
    token: "{{galleryUrl}}",
    label: "Gallery link",
    example: "https://studio.pic-time.com/alex-wedding",
  },
  {
    key: "galleryProvider",
    token: "{{galleryProvider}}",
    label: "Gallery provider",
    example: "Pic-Time",
  },
  {
    key: "galleryPassword",
    token: "{{galleryPassword}}",
    label: "Gallery password",
    example: "rivera2026",
  },
  {
    key: "galleryDownloadPin",
    token: "{{galleryDownloadPin}}",
    label: "Download PIN",
    example: "4821",
  },
  {
    key: "galleryExpiresAt",
    token: "{{galleryExpiresAt}}",
    label: "Gallery expiry",
    example: "April 17, 2027",
  },
  {
    key: "galleryMessage",
    token: "{{galleryMessage}}",
    label: "Gallery note",
    example: "It was such a joy capturing your day!",
  },
  {
    key: "eventType",
    token: "{{eventType}}",
    label: "Inquiry type",
    example: "wedding",
  },
  {
    key: "availabilityNote",
    token: "{{availabilityNote}}",
    label: "Date availability (inquiry)",
    example: "Great news — Saturday, October 17, 2026 is currently open on my calendar!",
  },
  {
    key: "callTimes",
    token: "{{callTimes}}",
    label: "Call times (inquiry)",
    example: "• Tue, Dec 22 · 5:30 – 6:00 PM",
  },
  {
    key: "callLink",
    token: "{{callLink}}",
    label: "Pick-a-time link (inquiry)",
    example: "https://studio.example/book/invite/sample",
  },
] as const;

export function buildSampleTemplateVars(
  studio: WorkspaceStudioInfo | string,
): TemplateVars {
  const studioVars =
    typeof studio === "string"
      ? buildStudioMergeVars({ name: studio, businessName: studio })
      : buildStudioMergeVars(studio);

  return {
    clientName: "Alex Rivera",
    clientFirstName: "Alex",
    studioName: studioVars.studioName,
    businessName: studioVars.businessName,
    legalName: studioVars.legalName,
    photographerName:
      (typeof studio !== "string" && studio.photographerName?.trim()) ||
      "Jordan Taylor",
    studioEmail: studioVars.studioEmail || "hello@yourstudio.com",
    studioPhone: studioVars.studioPhone || "(555) 123-4567",
    studioWebsite: studioVars.studioWebsite || "https://yourstudio.com",
    studioAddress: studioVars.studioAddress || "123 Main St, Denver, CO 80202",
    studioInstagram: studioVars.studioInstagram || "@yourstudio",
    jobTitle: "Wedding Photography — Alex Rivera",
    packageName: "Wedding Photography",
    eventDate: "Saturday, October 17, 2026",
    portalUrl: "https://studio.example/c/sample-portal",
    paymentAmount: "$3,000.00",
    paymentDueDate: "September 17, 2026",
    balanceDue: "$3,000.00",
    packageTotal: "$4,500.00",
    galleryUrl: "https://studio.pic-time.com/alex-wedding",
    galleryProvider: "Pic-Time",
    galleryPassword: "rivera2026",
    galleryDownloadPin: "4821",
    galleryExpiresAt: "April 17, 2027",
    galleryMessage: "It was such a joy capturing your day!",
    eventType: "wedding",
    availabilityNote:
      "Great news — Saturday, October 17, 2026 is currently open on my calendar!",
    callTimes:
      "• Tue, Dec 22 · 5:30 – 6:00 PM\n• Wed, Dec 23 · 7:00 – 7:30 PM\n• Mon, Dec 28 · 6:00 – 6:30 PM",
    callLink: "https://studio.example/book/invite/sample",
  };
}

export type TriggerMeta = {
  value: MessageTrigger;
  label: string;
  description: string;
};

export const TRIGGER_OPTIONS: readonly TriggerMeta[] = [
  {
    value: "questionnaire",
    label: "Questionnaire reminder",
    description: "Uses each package's questionnaire timing before the event (booked jobs).",
  },
  {
    value: "final_payment_reminder",
    label: "Final payment reminder",
    description: "Uses each package's reminder timing before the final balance due date.",
  },
  {
    value: "gallery_ready",
    label: "Gallery delivery",
    description: "Sends when you share a job's final image gallery with the client.",
  },
  {
    value: "before_event",
    label: "Days before event",
    description: "Sends automatically a set number of days before the event date (booked jobs).",
  },
  {
    value: "after_event",
    label: "Days after event",
    description: "Sends automatically a set number of days after the event date (booked or completed jobs).",
  },
  {
    value: "manual",
    label: "Draft / manual only",
    description: "Saved in your template library without an automatic cron schedule.",
  },
  {
    value: "inquiry_reply",
    label: "New inquiry reply",
    description:
      "Starting draft for replying to a new inquiry. Never sends on its own — you review and send each reply.",
  },
] as const;

export type SystemTemplateDefault = {
  systemKey: string;
  name: string;
  channel: MessageChannel;
  trigger: MessageTrigger;
  offsetDays: number | null;
  subject: string | null;
  body: string;
  ctaLabel: string | null;
};

export const SYSTEM_TEMPLATE_DEFAULTS: readonly SystemTemplateDefault[] = [
  {
    systemKey: "questionnaire:email",
    name: "Questionnaire reminder (Email)",
    channel: "email",
    trigger: "questionnaire",
    offsetDays: null,
    subject: "Questionnaire for your upcoming session",
    body: "Hi {{clientName}},\n\nPlease fill out your questionnaire so we can prepare for {{jobTitle}}.",
    ctaLabel: "Open your client portal",
  },
  {
    systemKey: "questionnaire:sms",
    name: "Questionnaire reminder (SMS)",
    channel: "sms",
    trigger: "questionnaire",
    offsetDays: null,
    subject: null,
    body: "{{studioName}}: Please fill out your questionnaire for {{jobTitle}}: {{portalUrl}}",
    ctaLabel: null,
  },
  {
    systemKey: "final_payment_reminder:email",
    name: "Final payment reminder (Email)",
    channel: "email",
    trigger: "final_payment_reminder",
    offsetDays: null,
    subject: "Reminder: final payment due soon",
    body: "Hi {{clientName}},\n\nThis is a reminder that your final payment of {{paymentAmount}} is due on {{paymentDueDate}}.",
    ctaLabel: "Pay in your client portal",
  },
  {
    systemKey: "final_payment_reminder:sms",
    name: "Final payment reminder (SMS)",
    channel: "sms",
    trigger: "final_payment_reminder",
    offsetDays: null,
    subject: null,
    body: "{{studioName}}: Final payment of {{paymentAmount}} is due {{paymentDueDate}}. Pay here: {{portalUrl}}",
    ctaLabel: null,
  },
  {
    systemKey: "gallery_ready:email",
    name: "Final gallery ready (Email)",
    channel: "email",
    trigger: "gallery_ready",
    offsetDays: null,
    subject: "Your final gallery is ready — {{jobTitle}}",
    body: "Hi {{clientFirstName}},\n\nYour final image gallery for {{jobTitle}} is ready to view and download!\n\n{{galleryMessage}}",
    ctaLabel: "View your gallery",
  },
  {
    systemKey: "gallery_ready:sms",
    name: "Final gallery ready (SMS)",
    channel: "sms",
    trigger: "gallery_ready",
    offsetDays: null,
    subject: null,
    body: "{{studioName}}: Your final gallery for {{jobTitle}} is ready! View it here: {{portalUrl}}",
    ctaLabel: null,
  },
  {
    systemKey: "inquiry_reply:email",
    name: "New inquiry reply (Email)",
    channel: "email",
    trigger: "inquiry_reply",
    offsetDays: null,
    subject: "Thanks for reaching out, {{clientFirstName}}!",
    body: "Hi {{clientFirstName}},\n\nThank you so much for reaching out — I'm so glad you found me! {{availabilityNote}}\n\nI'd love to hop on a quick call to hear more about your plans and answer any questions. Here are a few times I'm free — just tap one to lock it in:\n\n{{callTimes}}\n\nIf none of those work, no worries — just reply here and we'll find another time.\n\nTalk soon,\n{{photographerName}}\n{{studioName}}",
    ctaLabel: null,
  },
  {
    systemKey: "inquiry_reply:sms",
    name: "New inquiry follow-up (SMS)",
    channel: "sms",
    trigger: "inquiry_reply",
    offsetDays: null,
    subject: null,
    body: "Hi {{clientFirstName}}! It's {{photographerName}} with {{studioName}} — thanks so much for reaching out! I just emailed you a few times to chat. Grab whichever works best here: {{callLink}}",
    ctaLabel: null,
  },
] as const;

export function findSystemTemplateDefault(
  systemKey: string | null | undefined,
): SystemTemplateDefault | undefined {
  if (!systemKey) return undefined;
  return SYSTEM_TEMPLATE_DEFAULTS.find((t) => t.systemKey === systemKey);
}

/**
 * Ensures the 4 built-in automation templates exist for a workspace.
 * Atomic and idempotent via the unique (workspace_id, system_key) index.
 */
export async function ensureDefaultMessageTemplates(
  db: Db,
  workspaceId: string,
): Promise<void> {
  await db
    .insert(messageTemplates)
    .values(
      SYSTEM_TEMPLATE_DEFAULTS.map((tpl) => ({
        id: createId(),
        workspaceId,
        systemKey: tpl.systemKey,
        name: tpl.name,
        channel: tpl.channel,
        trigger: tpl.trigger,
        offsetDays: tpl.offsetDays,
        subject: tpl.subject,
        body: tpl.body,
        ctaLabel: tpl.ctaLabel,
        enabled: true,
        isSystem: true,
      })),
    )
    .onConflictDoNothing({
      target: [messageTemplates.workspaceId, messageTemplates.systemKey],
    });
}

export async function listWorkspaceTemplates(
  db: Db,
  workspaceId: string,
): Promise<MessageTemplate[]> {
  const existing = await db.query.messageTemplates.findMany({
    where: eq(messageTemplates.workspaceId, workspaceId),
    orderBy: [
      asc(messageTemplates.trigger),
      asc(messageTemplates.channel),
      asc(messageTemplates.createdAt),
    ],
  });
  const presentKeys = new Set(
    existing.map((t) => t.systemKey).filter((k): k is string => Boolean(k)),
  );
  const missingDefaults = SYSTEM_TEMPLATE_DEFAULTS.some(
    (d) => !presentKeys.has(d.systemKey),
  );
  if (!missingDefaults) {
    return existing;
  }
  await ensureDefaultMessageTemplates(db, workspaceId);
  return db.query.messageTemplates.findMany({
    where: eq(messageTemplates.workspaceId, workspaceId),
    orderBy: [
      asc(messageTemplates.trigger),
      asc(messageTemplates.channel),
      asc(messageTemplates.createdAt),
    ],
  });
}

export function describeTrigger(
  trigger: MessageTrigger,
  offsetDays: number | null,
): string {
  switch (trigger) {
    case "questionnaire":
      return "Package questionnaire schedule";
    case "final_payment_reminder":
      return "Package final payment schedule";
    case "gallery_ready":
      return "When final gallery is shared";
    case "before_event": {
      const days = offsetDays ?? 1;
      if (days === 0) return "Day of event";
      return `${days} ${days === 1 ? "day" : "days"} before event`;
    }
    case "after_event": {
      const days = offsetDays ?? 1;
      if (days === 0) return "Day of event";
      return `${days} ${days === 1 ? "day" : "days"} after event`;
    }
    case "manual":
      return "Draft / manual only";
    case "inquiry_reply":
      return "Inquiry reply draft (review & send)";
  }
}

export function renderMessageText(
  template: string,
  vars: Partial<Record<string, string>>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? "");
}

export function renderEmailSubject(
  subjectTemplate: string,
  vars: Partial<Record<string, string>>,
): string {
  return renderMessageText(subjectTemplate, vars)
    .replace(/[\r\n]+/g, " ")
    .trim();
}

export function renderBrandedTemplateEmail(opts: {
  brand: ResolvedBrand;
  studioName: string;
  studioInfo?: WorkspaceStudioInfo;
  bodyTemplate: string;
  ctaLabel?: string | null;
  portalUrl?: string;
  vars: Partial<Record<string, string>>;
}): string {
  const renderedBody = renderMessageText(opts.bodyTemplate, opts.vars).trim();
  const paragraphs = renderedBody
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const safe = escapeHtml(block).replace(/\r?\n/g, "<br />");
      return `<p style="margin:0 0 12px;">${safe}</p>`;
    });

  const ctaText = opts.ctaLabel?.trim()
    ? renderMessageText(opts.ctaLabel.trim(), opts.vars).trim()
    : "";
  const ctaHtml =
    ctaText && opts.portalUrl
      ? brandedPortalLink(opts.portalUrl, ctaText, opts.brand.accentColor)
      : "";

  return wrapBrandedEmailHtml({
    brand: opts.brand,
    studioName: opts.studioName,
    studioInfo: opts.studioInfo,
    bodyHtml: `${paragraphs.join("\n")}${ctaHtml ? `\n${ctaHtml}` : ""}`,
  });
}

export function buildJobTemplateVars(opts: {
  studio: WorkspaceStudioInfo;
  timezone: string;
  clientName: string;
  jobTitle: string;
  packageName?: string | null;
  eventDate: Date;
  packageTotalCents: number;
  payments: { kind: string; status: string; amountCents: number; dueAt: Date | null }[];
  portalUrl: string;
  focusPayment?: { amountCents: number; dueAt: Date | null } | null;
  gallery?: {
    url?: string | null;
    providerName?: string | null;
    password?: string | null;
    downloadPin?: string | null;
    expiresAt?: Date | null;
    message?: string | null;
  } | null;
}): TemplateVars {
  const firstName = opts.clientName.trim().split(/\s+/)[0] || opts.clientName;
  const studioVars = buildStudioMergeVars(opts.studio);
  const targetPayment =
    opts.focusPayment ??
    opts.payments.find((p) => p.kind === "final" && p.status !== "completed") ??
    opts.payments.find((p) => p.status !== "completed") ??
    null;

  const formatDate = (date: Date, includeWeekday: boolean) => {
    try {
      return date.toLocaleDateString("en-US", {
        ...(includeWeekday ? { weekday: "long" as const } : {}),
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: opts.timezone,
      });
    } catch {
      return date.toLocaleDateString("en-US", {
        ...(includeWeekday ? { weekday: "long" as const } : {}),
        month: "long",
        day: "numeric",
        year: "numeric",
      });
    }
  };

  const balance = balanceDueCents(opts.packageTotalCents, opts.payments);

  return {
    clientName: opts.clientName,
    clientFirstName: firstName,
    ...studioVars,
    studioName: resolveStudioName(opts.studio),
    jobTitle: opts.jobTitle,
    packageName: opts.packageName ?? "",
    eventDate: formatDate(opts.eventDate, true),
    portalUrl: opts.portalUrl,
    paymentAmount: targetPayment ? formatCents(targetPayment.amountCents) : formatCents(balance),
    paymentDueDate: targetPayment?.dueAt ? formatDate(targetPayment.dueAt, false) : "",
    balanceDue: formatCents(balance),
    packageTotal: formatCents(opts.packageTotalCents),
    galleryUrl: opts.gallery?.url ?? "",
    galleryProvider: opts.gallery?.providerName ?? "",
    galleryPassword: opts.gallery?.password ?? "",
    galleryDownloadPin: opts.gallery?.downloadPin ?? "",
    galleryExpiresAt: opts.gallery?.expiresAt
      ? formatDate(opts.gallery.expiresAt, false)
      : "",
    galleryMessage: opts.gallery?.message ?? "",
    eventType: "",
    availabilityNote: "",
    callTimes: "",
    callLink: "",
  };
}

const rawTemplateFormSchema = z.object({
  name: z.string().trim().min(1).max(120),
  channel: z.enum(["email", "sms"]),
  trigger: z.enum([
    "questionnaire",
    "final_payment_reminder",
    "gallery_ready",
    "before_event",
    "after_event",
    "manual",
    "inquiry_reply",
  ]),
  offsetDays: z.string().trim().optional().default(""),
  subject: z.string().trim().max(200).optional().default(""),
  body: z.string().trim().min(1).max(20_000),
  ctaLabel: z.string().trim().max(80).optional().default(""),
  enabled: z.boolean(),
});

export type ParsedTemplateInput = {
  name: string;
  channel: MessageChannel;
  trigger: MessageTrigger;
  offsetDays: number | null;
  subject: string | null;
  body: string;
  ctaLabel: string | null;
  enabled: boolean;
};

export function parseTemplateFormData(
  form: FormData,
):
  | { ok: true; data: ParsedTemplateInput }
  | {
      ok: false;
      errorCode:
        | "template_invalid"
        | "template_subject_required"
        | "template_offset_invalid"
        | "template_sms_too_long";
    } {
  const parsed = rawTemplateFormSchema.safeParse({
    name: String(form.get("name") ?? ""),
    channel: String(form.get("channel") ?? ""),
    trigger: String(form.get("trigger") ?? ""),
    offsetDays: String(form.get("offsetDays") ?? ""),
    subject: String(form.get("subject") ?? ""),
    body: String(form.get("body") ?? ""),
    ctaLabel: String(form.get("ctaLabel") ?? ""),
    enabled: form.get("enabled") === "on" || form.get("enabled") === "true",
  });

  if (!parsed.success) {
    return { ok: false, errorCode: "template_invalid" };
  }

  const d = parsed.data;

  if (d.channel === "email" && !d.subject) {
    return { ok: false, errorCode: "template_subject_required" };
  }

  if (d.channel === "sms" && d.body.length > 1_600) {
    return { ok: false, errorCode: "template_sms_too_long" };
  }

  let offsetDays: number | null = null;
  if (d.trigger === "before_event" || d.trigger === "after_event") {
    if (!/^\d+$/.test(d.offsetDays)) {
      return { ok: false, errorCode: "template_offset_invalid" };
    }
    const n = Number.parseInt(d.offsetDays, 10);
    if (!Number.isFinite(n) || n < 0 || n > 365) {
      return { ok: false, errorCode: "template_offset_invalid" };
    }
    offsetDays = n;
  }

  return {
    ok: true,
    data: {
      name: d.name,
      channel: d.channel,
      trigger: d.trigger,
      offsetDays,
      subject: d.channel === "email" ? d.subject : null,
      body: d.body,
      ctaLabel: d.channel === "email" && d.ctaLabel ? d.ctaLabel : null,
      enabled: d.enabled,
    },
  };
}
