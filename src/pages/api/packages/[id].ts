import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { packages } from "../../../db/schema";
import { parsePackageForm } from "../../../lib/packages";
import { requirePhotographer } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const packageId = context.params.id;
  if (!packageId) return context.redirect("/app/packages");

  const existing = await db.query.packages.findFirst({
    where: and(
      eq(packages.id, packageId),
      eq(packages.workspaceId, workspace.id),
    ),
  });
  if (!existing) {
    return context.redirect("/app/packages?error=package_not_found");
  }

  const form = await context.request.formData();
  const intent = String(form.get("intent") ?? "update");

  if (intent === "delete") {
    await db
      .delete(packages)
      .where(
        and(eq(packages.id, existing.id), eq(packages.workspaceId, workspace.id)),
      );
    return context.redirect("/app/packages?notice=package_deleted");
  }

  const parsed = parsePackageForm(form);
  if (!parsed.ok) {
    return context.redirect(
      `/app/packages/${encodeURIComponent(existing.id)}?error=${encodeURIComponent(parsed.errorCode)}`,
    );
  }

  const data = parsed.data;
  try {
    await db
      .update(packages)
      .set({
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
        active: data.active,
        updatedAt: new Date(),
      })
      .where(
        and(eq(packages.id, existing.id), eq(packages.workspaceId, workspace.id)),
      );

    return context.redirect(
      `/app/packages/${encodeURIComponent(existing.id)}?notice=package_updated`,
    );
  } catch (error) {
    console.error("Failed to update package", error);
    return context.redirect(
      `/app/packages/${encodeURIComponent(existing.id)}?error=package_save_failed`,
    );
  }
};
