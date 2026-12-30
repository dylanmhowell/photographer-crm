import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { proposalTemplates } from "../../../db/schema";
import { createId } from "../../../lib/id";
import { parseProposalTemplateForm } from "../../../lib/proposals";
import { requirePhotographer } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const templateId = context.params.id;
  if (!templateId) {
    return context.redirect("/app/proposals");
  }

  const existing = await db.query.proposalTemplates.findFirst({
    where: and(
      eq(proposalTemplates.id, templateId),
      eq(proposalTemplates.workspaceId, workspace.id),
    ),
  });

  if (!existing) {
    return context.redirect("/app/proposals?error=proposal_template_not_found");
  }

  const form = await context.request.formData();
  const intent = String(form.get("intent") ?? "update");

  if (intent === "delete") {
    await db
      .delete(proposalTemplates)
      .where(
        and(
          eq(proposalTemplates.id, existing.id),
          eq(proposalTemplates.workspaceId, workspace.id),
        ),
      );
    return context.redirect("/app/proposals?notice=proposal_template_deleted");
  }

  if (intent === "duplicate") {
    const newId = createId();
    await db.insert(proposalTemplates).values({
      id: newId,
      workspaceId: workspace.id,
      name: `${existing.name} (Copy)`.slice(0, 120),
      intro: existing.intro,
      packageSectionTitle: existing.packageSectionTitle,
      addonsSectionTitle: existing.addonsSectionTitle,
      options: existing.options.map((opt) => ({ ...opt, id: createId() })),
      addons: existing.addons.map((addon) => ({ ...addon, id: createId() })),
      taxPresetId: existing.taxPresetId,
      paymentSchedule: existing.paymentSchedule,
      automations: existing.automations,
      contractBody: existing.contractBody,
      questionnaireTemplate: existing.questionnaireTemplate,
      active: existing.active,
      sortOrder: existing.sortOrder + 1,
    });
    return context.redirect(
      `/app/proposals/${encodeURIComponent(newId)}?notice=proposal_template_duplicated`,
    );
  }

  const parsed = parseProposalTemplateForm(form);
  if (!parsed.ok) {
    return context.redirect(
      `/app/proposals/${encodeURIComponent(existing.id)}?error=${encodeURIComponent(parsed.errorCode)}`,
    );
  }

  const data = parsed.data;

  try {
    await db
      .update(proposalTemplates)
      .set({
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
        active: data.active,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(proposalTemplates.id, existing.id),
          eq(proposalTemplates.workspaceId, workspace.id),
        ),
      );

    return context.redirect(
      `/app/proposals/${encodeURIComponent(existing.id)}?notice=proposal_template_updated`,
    );
  } catch (error) {
    console.error("Failed to update proposal template", error);
    return context.redirect(
      `/app/proposals/${encodeURIComponent(existing.id)}?error=proposal_template_save_failed`,
    );
  }
};
