import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../../db";
import { inquiries, type TaxCategory } from "../../../db/schema";
import {
  createJobFromPackage,
  createJobFromProposalTemplate,
  type ProposalItemTaxOverride,
} from "../../../lib/jobs";
import { dollarsToCents } from "../../../lib/money";
import { requirePhotographer } from "../../../lib/request";
import {
  parseJobTaxSelectionFromForm,
  parseOptionalTaxRatePercent,
} from "../../../lib/tax";

const createJobSchema = z.object({
  source: z.enum(["package", "template"]).default("package"),
  packageId: z.string().trim().max(64).optional(),
  proposalTemplateId: z.string().trim().max(64).optional(),
  existingClientId: z.string().trim().max(64).optional(),
  clientName: z.string().trim().min(1).max(120),
  clientEmail: z.string().trim().max(254).pipe(z.email()),
  secondaryName: z.string().trim().max(120).optional(),
  secondaryEmail: z
    .union([z.literal(""), z.string().trim().max(254).pipe(z.email())])
    .optional(),
  phone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(5_000).optional(),
  eventDateRaw: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  override: z.string().trim().max(20).optional(),
  inquiryId: z.string().trim().max(64).optional(),
});

async function linkInquiry(
  db: Db,
  workspaceId: string,
  inquiryId: string | undefined,
  jobId: string,
) {
  if (!inquiryId) return;
  await db
    .update(inquiries)
    .set({ jobId, updatedAt: new Date() })
    .where(and(eq(inquiries.id, inquiryId), eq(inquiries.workspaceId, workspaceId)));
}

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const form = await context.request.formData();
  const parsed = createJobSchema.safeParse({
    source: String(form.get("source") ?? "package").trim() || "package",
    packageId: String(form.get("packageId") ?? "").trim() || undefined,
    proposalTemplateId:
      String(form.get("proposalTemplateId") ?? "").trim() || undefined,
    existingClientId: String(form.get("existingClientId") ?? "").trim() || undefined,
    clientName: String(form.get("clientName") ?? ""),
    clientEmail: String(form.get("clientEmail") ?? ""),
    secondaryName: String(form.get("secondaryName") ?? "").trim() || undefined,
    secondaryEmail: String(form.get("secondaryEmail") ?? "").trim() || undefined,
    phone: String(form.get("phone") ?? "").trim() || undefined,
    notes: String(form.get("notes") ?? "").trim() || undefined,
    eventDateRaw: String(form.get("eventDate") ?? "").trim(),
    override: String(form.get("packageTotalDollars") ?? "").trim() || undefined,
    inquiryId: String(form.get("inquiryId") ?? "").trim() || undefined,
  });

  if (!parsed.success) {
    const firstPath = parsed.error.issues[0]?.path[0];
    if (firstPath === "eventDateRaw") {
      return context.redirect("/app/jobs/new?error=invalid_date");
    }
    return context.redirect("/app/jobs/new?error=missing_fields");
  }

  const {
    source,
    packageId,
    proposalTemplateId,
    existingClientId,
    clientName,
    clientEmail,
    secondaryName,
    secondaryEmail,
    phone,
    notes,
    eventDateRaw,
    override,
    inquiryId,
  } = parsed.data;

  const eventDate = new Date(`${eventDateRaw}T12:00:00Z`);
  if (Number.isNaN(eventDate.getTime())) {
    return context.redirect("/app/jobs/new?error=invalid_date");
  }

  const taxSelectionParsed = parseJobTaxSelectionFromForm(form);
  if (!taxSelectionParsed.ok) {
    return context.redirect("/app/jobs/new?error=invalid_tax_rate");
  }
  const taxSelection = taxSelectionParsed.selection;

  try {
    if (source === "template") {
      if (!proposalTemplateId) {
        return context.redirect("/app/jobs/new?error=missing_fields");
      }

      // Parse optional per-product tax overrides for options & add-ons in this proposal.
      const itemIds = form.getAll("proposalTaxItemId").map((v) => String(v).trim());
      const itemCategories = form
        .getAll("proposalTaxItemCategory")
        .map((v) => String(v).trim());
      const itemRates = form
        .getAll("proposalTaxItemRate")
        .map((v) => String(v).trim());
      const itemTaxOverrides: Record<string, ProposalItemTaxOverride> = {};

      for (let i = 0; i < itemIds.length; i++) {
        const itemId = itemIds[i];
        if (!itemId) continue;
        const catRaw = itemCategories[i] ?? "";
        const rateRaw = itemRates[i] ?? "";
        const parsedRate = parseOptionalTaxRatePercent(rateRaw);
        if (parsedRate === undefined) {
          return context.redirect("/app/jobs/new?error=invalid_tax_rate");
        }
        const entry: ProposalItemTaxOverride = {};
        if (catRaw === "service" || catRaw === "item" || catRaw === "exempt") {
          entry.taxCategory = catRaw;
        }
        if (rateRaw.trim() !== "") {
          entry.taxRateOverrideMilliPct = parsedRate;
        } else if (catRaw !== "") {
          // Explicit category override with blank rate clears any template custom rate
          entry.taxRateOverrideMilliPct = null;
        }
        if (
          entry.taxCategory !== undefined ||
          entry.taxRateOverrideMilliPct !== undefined
        ) {
          itemTaxOverrides[itemId] = entry;
        }
      }

      const { jobId } = await createJobFromProposalTemplate(db, {
        workspaceId: workspace.id,
        proposalTemplateId,
        existingClientId,
        clientName,
        clientEmail,
        secondaryName,
        secondaryEmail: secondaryEmail || undefined,
        phone,
        notes,
        eventDate,
        taxSelection,
        ...(Object.keys(itemTaxOverrides).length > 0 ? { itemTaxOverrides } : {}),
      });
      await linkInquiry(db, workspace.id, inquiryId, jobId);
      return context.redirect(`/app/jobs/${encodeURIComponent(jobId)}`);
    }

    if (!packageId) {
      return context.redirect("/app/jobs/new?error=missing_fields");
    }

    let packageTotalCents: number | undefined;
    if (override !== undefined) {
      const dollars = Number(override);
      if (!Number.isFinite(dollars) || dollars < 0 || dollars > 1_000_000) {
        return context.redirect("/app/jobs/new?error=invalid_amount");
      }
      packageTotalCents = dollarsToCents(dollars);
    }

    const pkgTaxCatRaw = String(form.get("itemTaxCategoryOverride") ?? "").trim();
    const itemTaxCategoryOverride: TaxCategory | undefined =
      pkgTaxCatRaw === "service" ||
      pkgTaxCatRaw === "item" ||
      pkgTaxCatRaw === "exempt"
        ? pkgTaxCatRaw
        : undefined;

    const pkgTaxRateRaw = String(form.get("itemTaxRateOverride") ?? "").trim();
    let itemTaxRateOverrideMilliPct: number | null | undefined = undefined;
    if (pkgTaxRateRaw !== "") {
      const parsedRate = parseOptionalTaxRatePercent(pkgTaxRateRaw);
      if (parsedRate === undefined) {
        return context.redirect("/app/jobs/new?error=invalid_tax_rate");
      }
      itemTaxRateOverrideMilliPct = parsedRate;
    } else if (itemTaxCategoryOverride) {
      // Explicit category override with blank rate clears any package custom rate
      itemTaxRateOverrideMilliPct = null;
    }

    const { jobId } = await createJobFromPackage(db, {
      workspaceId: workspace.id,
      packageId,
      existingClientId,
      clientName,
      clientEmail,
      secondaryName,
      secondaryEmail: secondaryEmail || undefined,
      phone,
      notes,
      eventDate,
      packageTotalCents,
      taxSelection,
      itemTaxCategoryOverride,
      itemTaxRateOverrideMilliPct,
    });
    await linkInquiry(db, workspace.id, inquiryId, jobId);
    return context.redirect(`/app/jobs/${encodeURIComponent(jobId)}`);
  } catch (error) {
    console.error("Failed to create job", error);
    return context.redirect("/app/jobs/new?error=job_create_failed");
  }
};
