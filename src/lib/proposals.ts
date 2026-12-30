import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db";
import {
  proposalTemplates,
  type PackageAutomations,
  type PaymentSchedule,
  type ProposalAddonOption,
  type ProposalPackageOption,
  type ProposalSelection,
  type ProposalSnapshot,
  type TaxCategory,
} from "../db/schema";
import { createId } from "./id";
import { dollarsToCents, formatCents } from "./money";
import {
  DEFAULT_QUESTIONNAIRE,
  DEFAULT_WEDDING_AUTOMATIONS,
  DEFAULT_WEDDING_SCHEDULE,
} from "./payments-schedule";
import { buildStudioMergeVars, type WorkspaceStudioInfo } from "./studio";
import {
  MAX_TAX_RATE_MILLI_PCT,
  normalizeTaxCategory,
  normalizeTaxLabel,
  parseOptionalTaxRatePercent,
  TAX_EXEMPT_PRESET_ID,
} from "./tax";

const taxCategorySchema = z.enum(["service", "item", "exempt"]);

const optionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  priceCents: z.number().int().min(0).max(100_000_000),
  badge: z.string().trim().max(40).optional(),
  taxCategory: taxCategorySchema.optional(),
  taxRateOverrideMilliPct: z
    .number()
    .int()
    .min(0)
    .max(MAX_TAX_RATE_MILLI_PCT)
    .nullable()
    .optional(),
});

const addonSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  priceCents: z.number().int().min(0).max(100_000_000),
  taxCategory: taxCategorySchema.optional(),
  taxRateOverrideMilliPct: z
    .number()
    .int()
    .min(0)
    .max(MAX_TAX_RATE_MILLI_PCT)
    .nullable()
    .optional(),
});

export type ParsedProposalTemplate = {
  name: string;
  intro: string | null;
  packageSectionTitle: string;
  addonsSectionTitle: string;
  options: ProposalPackageOption[];
  addons: ProposalAddonOption[];
  taxPresetId: string | null;
  paymentSchedule: PaymentSchedule;
  automations: PackageAutomations;
  contractBody: string | null;
  active: boolean;
};

export function buildWeddingProposalPreset(): ParsedProposalTemplate {
  return {
    name: "Wedding Proposal",
    intro:
      "Thank you for reaching out about your wedding day! Choose the coverage that fits your celebration below, and add any optional extras you would like included.",
    packageSectionTitle: "Choose your wedding coverage",
    addonsSectionTitle: "Optional add-ons",
    options: [
      {
        id: createId(),
        name: "6 Hours of Coverage",
        description:
          "Ideal for intimate weddings — ceremony, portraits, and key reception highlights with an online gallery.",
        priceCents: 320_000,
      },
      {
        id: createId(),
        name: "8 Hours of Coverage",
        description:
          "Full-day storytelling from getting ready through dancing, with a complete high-resolution gallery.",
        priceCents: 450_000,
        badge: "Most popular",
      },
      {
        id: createId(),
        name: "10 Hours of Coverage",
        description:
          "Extended start-to-finish coverage for larger celebrations, portraits, and your grand exit.",
        priceCents: 580_000,
      },
    ],
    addons: [
      {
        id: createId(),
        name: "Engagement Session",
        description:
          "90-minute outdoor session prior to your wedding with full edited gallery.",
        priceCents: 65_000,
      },
      {
        id: createId(),
        name: "Rehearsal Dinner Coverage",
        description:
          "2 hours of candid documentary coverage the evening before the wedding.",
        priceCents: 90_000,
      },
      {
        id: createId(),
        name: "Second Photographer",
        description:
          "Additional perspective for getting ready, ceremony reactions, and cocktail hour.",
        priceCents: 75_000,
      },
    ],
    paymentSchedule: DEFAULT_WEDDING_SCHEDULE,
    automations: DEFAULT_WEDDING_AUTOMATIONS,
    taxPresetId: null,
    contractBody: null,
    active: true,
  };
}

export async function seedDefaultProposalTemplates(db: Db, workspaceId: string) {
  const existing = await db.query.proposalTemplates.findFirst({
    where: eq(proposalTemplates.workspaceId, workspaceId),
    columns: { id: true },
  });
  if (existing) return;

  const preset = buildWeddingProposalPreset();
  await db.insert(proposalTemplates).values({
    id: createId(),
    workspaceId,
    name: preset.name,
    intro: preset.intro,
    packageSectionTitle: preset.packageSectionTitle,
    addonsSectionTitle: preset.addonsSectionTitle,
    options: preset.options,
    addons: preset.addons,
    paymentSchedule: preset.paymentSchedule,
    automations: preset.automations,
    contractBody: preset.contractBody,
    questionnaireTemplate: DEFAULT_QUESTIONNAIRE,
    active: preset.active,
    sortOrder: 0,
  });
}

export type ProposalTemplateParseResult =
  | { ok: true; data: ParsedProposalTemplate }
  | {
      ok: false;
      errorCode:
        | "invalid_proposal_template"
        | "proposal_options_required"
        | "invalid_amount"
        | "invalid_tax_rate"
        | "invalid_payment_schedule";
    };

function parseDollarsField(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) return null;
  return dollarsToCents(num);
}

export function parseProposalTemplateForm(
  form: FormData,
): ProposalTemplateParseResult {
  const name = String(form.get("name") ?? "").trim();
  if (!name || name.length > 120) {
    return { ok: false, errorCode: "invalid_proposal_template" };
  }

  const introRaw = String(form.get("intro") ?? "").trim();
  if (introRaw.length > 4_000) {
    return { ok: false, errorCode: "invalid_proposal_template" };
  }

  const packageSectionTitle =
    String(form.get("packageSectionTitle") ?? "").trim() ||
    "Choose your package";
  const addonsSectionTitle =
    String(form.get("addonsSectionTitle") ?? "").trim() || "Optional add-ons";

  if (packageSectionTitle.length > 120 || addonsSectionTitle.length > 120) {
    return { ok: false, errorCode: "invalid_proposal_template" };
  }

  const contractBodyRaw = String(form.get("contractBody") ?? "").trim();
  if (contractBodyRaw.length > 50_000) {
    return { ok: false, errorCode: "invalid_proposal_template" };
  }

  const active =
    form.get("active") === "on" ||
    form.get("active") === "true" ||
    form.get("active") === "1";

  const taxPresetRaw = String(form.get("taxPresetId") ?? "").trim();
  const taxPresetId =
    taxPresetRaw === ""
      ? null
      : taxPresetRaw === TAX_EXEMPT_PRESET_ID
        ? TAX_EXEMPT_PRESET_ID
        : taxPresetRaw.slice(0, 64);

  // Required package options
  const optIds = form.getAll("optionId").map((v) => String(v).trim());
  const optNames = form.getAll("optionName").map((v) => String(v).trim());
  const optPrices = form.getAll("optionPrice").map((v) => String(v).trim());
  const optDescs = form.getAll("optionDescription").map((v) => String(v).trim());
  const optBadges = form.getAll("optionBadge").map((v) => String(v).trim());
  const optTaxCategories = form.getAll("optionTaxCategory").map((v) => String(v).trim());
  const optTaxOverrides = form.getAll("optionTaxRateOverride").map((v) => String(v).trim());

  const options: ProposalPackageOption[] = [];
  const seenOptionIds = new Set<string>();
  const optCount = Math.max(optNames.length, optPrices.length);

  for (let i = 0; i < optCount; i++) {
    const optName = optNames[i] ?? "";
    const optPriceRaw = optPrices[i] ?? "";
    const optDesc = optDescs[i] ?? "";
    const optBadge = optBadges[i] ?? "";
    if (!optName && !optPriceRaw && !optDesc && !optBadge) continue;

    if (!optName) {
      return { ok: false, errorCode: "invalid_proposal_template" };
    }
    const priceCents = parseDollarsField(optPriceRaw);
    if (priceCents === null) {
      return { ok: false, errorCode: "invalid_amount" };
    }

    const taxCategory: TaxCategory = normalizeTaxCategory(optTaxCategories[i]);
    const taxRateOverrideMilliPct = parseOptionalTaxRatePercent(optTaxOverrides[i]);
    if (taxRateOverrideMilliPct === undefined) {
      return { ok: false, errorCode: "invalid_tax_rate" };
    }

    let id = optIds[i] || createId();
    if (seenOptionIds.has(id)) id = createId();
    seenOptionIds.add(id);

    const parsedOpt = optionSchema.safeParse({
      id,
      name: optName,
      description: optDesc || undefined,
      priceCents,
      badge: optBadge || undefined,
      taxCategory,
      ...(taxRateOverrideMilliPct !== null ? { taxRateOverrideMilliPct } : {}),
    });
    if (!parsedOpt.success) {
      return { ok: false, errorCode: "invalid_proposal_template" };
    }
    options.push(parsedOpt.data);
  }

  if (options.length === 0 || options.length > 25) {
    return { ok: false, errorCode: "proposal_options_required" };
  }

  // Optional add-ons
  const addonIds = form.getAll("addonId").map((v) => String(v).trim());
  const addonNames = form.getAll("addonName").map((v) => String(v).trim());
  const addonPrices = form.getAll("addonPrice").map((v) => String(v).trim());
  const addonDescs = form.getAll("addonDescription").map((v) => String(v).trim());
  const addonTaxCategories = form.getAll("addonTaxCategory").map((v) => String(v).trim());
  const addonTaxOverrides = form.getAll("addonTaxRateOverride").map((v) => String(v).trim());

  const addons: ProposalAddonOption[] = [];
  const seenAddonIds = new Set<string>();
  const addonCount = Math.max(addonNames.length, addonPrices.length);

  for (let i = 0; i < addonCount; i++) {
    const addonName = addonNames[i] ?? "";
    const addonPriceRaw = addonPrices[i] ?? "";
    const addonDesc = addonDescs[i] ?? "";
    if (!addonName && !addonPriceRaw && !addonDesc) continue;

    if (!addonName) {
      return { ok: false, errorCode: "invalid_proposal_template" };
    }
    const priceCents = parseDollarsField(addonPriceRaw);
    if (priceCents === null) {
      return { ok: false, errorCode: "invalid_amount" };
    }

    const taxCategory: TaxCategory = normalizeTaxCategory(addonTaxCategories[i]);
    const taxRateOverrideMilliPct = parseOptionalTaxRatePercent(addonTaxOverrides[i]);
    if (taxRateOverrideMilliPct === undefined) {
      return { ok: false, errorCode: "invalid_tax_rate" };
    }

    let id = addonIds[i] || createId();
    if (seenAddonIds.has(id)) id = createId();
    seenAddonIds.add(id);

    const parsedAddon = addonSchema.safeParse({
      id,
      name: addonName,
      description: addonDesc || undefined,
      priceCents,
      taxCategory,
      ...(taxRateOverrideMilliPct !== null ? { taxRateOverrideMilliPct } : {}),
    });
    if (!parsedAddon.success) {
      return { ok: false, errorCode: "invalid_proposal_template" };
    }
    addons.push(parsedAddon.data);
  }

  if (addons.length > 30) {
    return { ok: false, errorCode: "invalid_proposal_template" };
  }

  // Payment schedule
  const scheduleMode = String(form.get("paymentMode") ?? "retainer_then_final").trim();
  let paymentSchedule: PaymentSchedule;

  if (scheduleMode === "pay_in_full") {
    paymentSchedule = { mode: "pay_in_full" };
  } else if (scheduleMode === "retainer_then_final") {
    const retainerType = String(form.get("retainerType") ?? "fixed").trim();
    const retainerRaw = String(form.get("retainerValue") ?? "").trim();
    const finalDueRaw = String(form.get("finalDueDaysBefore") ?? "30").trim();
    const finalDueDaysBefore = Number(finalDueRaw);

    if (
      !Number.isInteger(finalDueDaysBefore) ||
      finalDueDaysBefore < 0 ||
      finalDueDaysBefore > 365
    ) {
      return { ok: false, errorCode: "invalid_payment_schedule" };
    }

    if (retainerType === "fixed") {
      const retainerCents = parseDollarsField(retainerRaw);
      if (retainerCents === null || retainerCents <= 0) {
        return { ok: false, errorCode: "invalid_payment_schedule" };
      }
      paymentSchedule = {
        mode: "retainer_then_final",
        retainerType: "fixed",
        retainerValue: retainerCents,
        finalDueDaysBefore,
      };
    } else if (retainerType === "percent") {
      const pct = Number(retainerRaw);
      if (!Number.isInteger(pct) || pct < 1 || pct > 99) {
        return { ok: false, errorCode: "invalid_payment_schedule" };
      }
      paymentSchedule = {
        mode: "retainer_then_final",
        retainerType: "percent",
        retainerValue: pct,
        finalDueDaysBefore,
      };
    } else {
      return { ok: false, errorCode: "invalid_payment_schedule" };
    }
  } else {
    return { ok: false, errorCode: "invalid_payment_schedule" };
  }

  // Automations
  const questionnaireRaw = String(form.get("questionnaireDaysBefore") ?? "").trim();
  let questionnaireDaysBefore: number | null = null;
  if (questionnaireRaw !== "") {
    const days = Number(questionnaireRaw);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      return { ok: false, errorCode: "invalid_proposal_template" };
    }
    questionnaireDaysBefore = days;
  }

  const reminderRaw = String(form.get("finalReminderDaysBeforeDue") ?? "7").trim();
  const finalReminderDaysBeforeDue = Number(reminderRaw);
  if (
    !Number.isInteger(finalReminderDaysBeforeDue) ||
    finalReminderDaysBeforeDue < 0 ||
    finalReminderDaysBeforeDue > 90
  ) {
    return { ok: false, errorCode: "invalid_proposal_template" };
  }

  return {
    ok: true,
    data: {
      name,
      intro: introRaw || null,
      packageSectionTitle,
      addonsSectionTitle,
      options,
      addons,
      taxPresetId,
      paymentSchedule,
      automations: {
        questionnaireDaysBefore,
        finalReminderDaysBeforeDue,
      },
      contractBody: contractBodyRaw || null,
      active,
    },
  };
}

export function proposalPriceRange(options: ProposalPackageOption[]): string {
  if (!options.length) return formatCents(0);
  const prices = options.map((o) => o.priceCents);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  if (min === max) return formatCents(min);
  return `${formatCents(min)} – ${formatCents(max)}`;
}

export function isAwaitingProposalSelection(job: {
  proposalSnapshot?: ProposalSnapshot | null;
  proposalSelection?: ProposalSelection | null;
}): boolean {
  return Boolean(job.proposalSnapshot && !job.proposalSelection);
}

export function canClientEditProposalSelection(job: {
  status: string;
  proposalSnapshot?: ProposalSnapshot | null;
  clientSignedAt?: Date | null;
  payments: { status: string }[];
}): boolean {
  if (!job.proposalSnapshot) return false;
  if (job.status === "cancelled" || job.status === "completed") return false;
  if (job.clientSignedAt) return false;
  if (job.payments.some((p) => p.status === "completed")) return false;
  return true;
}

export function describePaymentTerms(schedule: PaymentSchedule): string {
  if (schedule.mode === "pay_in_full") {
    return "Payment in full reserves the session date.";
  }
  return schedule.retainerType === "fixed"
    ? `$${(schedule.retainerValue / 100).toFixed(2)} retainer due to book; balance due ${schedule.finalDueDaysBefore} days before the event.`
    : `${schedule.retainerValue}% retainer due to book; balance due ${schedule.finalDueDaysBefore} days before the event.`;
}

export function renderProposalContract(params: {
  template: string;
  studio: WorkspaceStudioInfo;
  clientName: string;
  eventDate: Date;
  timezone: string;
  packageName: string;
  addons: { name: string; priceCents: number }[];
  totalCents: number;
  subtotalCents?: number;
  taxCents?: number;
  taxLabel?: string;
  schedule: PaymentSchedule;
}): string {
  const addonsSummary = params.addons.length
    ? params.addons.map((a) => `${a.name} (${formatCents(a.priceCents)})`).join(", ")
    : "None";

  const hasAddonsPlaceholder = params.template.includes("{{selectedAddons}}");
  const packageNameForContract =
    !hasAddonsPlaceholder && params.addons.length > 0
      ? `${params.packageName} + ${params.addons.map((a) => a.name).join(", ")}`
      : params.packageName;

  const subtotalCents = params.subtotalCents ?? params.totalCents;
  const taxCents = params.taxCents ?? 0;

  const vars: Record<string, string> = {
    ...buildStudioMergeVars(params.studio),
    clientName: params.clientName,
    eventDate: params.eventDate.toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: params.timezone,
    }),
    packageName: packageNameForContract,
    selectedAddons: addonsSummary,
    subtotal: formatCents(subtotalCents),
    taxLabel: normalizeTaxLabel(params.taxLabel),
    taxAmount: formatCents(taxCents),
    packageTotal: formatCents(params.totalCents),
    paymentTerms: describePaymentTerms(params.schedule),
  };

  return params.template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? "");
}
