import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { packages } from "../../../db/schema";
import { createId } from "../../../lib/id";
import { parsePackageForm } from "../../../lib/packages";
import { DEFAULT_QUESTIONNAIRE } from "../../../lib/payments-schedule";
import { requirePhotographer } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const form = await context.request.formData();
  const parsed = parsePackageForm(form);
  if (!parsed.ok) {
    return context.redirect(
      `/app/packages/new?error=${encodeURIComponent(parsed.errorCode)}`,
    );
  }

  const data = parsed.data;
  const id = createId();

  try {
    const existing = await db.query.packages.findMany({
      where: eq(packages.workspaceId, workspace.id),
      columns: { id: true },
    });

    await db.insert(packages).values({
      id,
      workspaceId: workspace.id,
      name: data.name,
      description: data.description,
      category: data.category,
      priceCents: data.priceCents,
      taxCategory: data.taxCategory,
      taxPresetId: data.taxPresetId,
      taxRateOverrideMilliPct: data.taxRateOverrideMilliPct,
      paymentSchedule: data.paymentSchedule,
      automations: data.automations,
      contractBody: data.contractBody,
      questionnaireTemplate: DEFAULT_QUESTIONNAIRE,
      active: data.active,
      sortOrder: existing.length,
    });

    return context.redirect(
      `/app/packages/${encodeURIComponent(id)}?notice=package_created`,
    );
  } catch (error) {
    console.error("Failed to create package", error);
    return context.redirect("/app/packages/new?error=package_save_failed");
  }
};
