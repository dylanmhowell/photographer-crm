import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { proposalTemplates } from "../../../db/schema";
import { createId } from "../../../lib/id";
import { DEFAULT_QUESTIONNAIRE } from "../../../lib/payments-schedule";
import {
  buildWeddingProposalPreset,
  parseProposalTemplateForm,
} from "../../../lib/proposals";
import { requirePhotographer } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const form = await context.request.formData();
  const intent = String(form.get("intent") ?? "create");

  if (intent === "seed_wedding") {
    const preset = buildWeddingProposalPreset();
    const id = createId();
    const existing = await db.query.proposalTemplates.findMany({
      where: eq(proposalTemplates.workspaceId, workspace.id),
      columns: { id: true },
    });

    await db.insert(proposalTemplates).values({
      id,
      workspaceId: workspace.id,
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
      sortOrder: existing.length,
    });

    return context.redirect(
      `/app/proposals/${encodeURIComponent(id)}?notice=proposal_template_created`,
    );
  }

  const parsed = parseProposalTemplateForm(form);
  if (!parsed.ok) {
    return context.redirect(
      `/app/proposals/new?error=${encodeURIComponent(parsed.errorCode)}`,
    );
  }

  const data = parsed.data;
  const id = createId();

  try {
    const existing = await db.query.proposalTemplates.findMany({
      where: eq(proposalTemplates.workspaceId, workspace.id),
      columns: { id: true },
    });

    await db.insert(proposalTemplates).values({
      id,
      workspaceId: workspace.id,
      name: data.name,
      intro: data.intro,
      packageSectionTitle: data.packageSectionTitle,
      addonsSectionTitle: data.addonsSectionTitle,
      options: data.options,
      addons: data.addons,
      taxPresetId: data.taxPresetId,
      paymentSchedule: data.paymentSchedule,
      automations: data.automations,
      contractBody: data.contractBody,
      questionnaireTemplate: DEFAULT_QUESTIONNAIRE,
      active: data.active,
      sortOrder: existing.length,
    });

    return context.redirect(
      `/app/proposals/${encodeURIComponent(id)}?notice=proposal_template_created`,
    );
  } catch (error) {
    console.error("Failed to create proposal template", error);
    return context.redirect(
      "/app/proposals/new?error=proposal_template_save_failed",
    );
  }
};
