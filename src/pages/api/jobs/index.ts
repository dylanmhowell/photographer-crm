import type { APIRoute } from "astro";
import { createJobFromPackage } from "../../../lib/jobs";
import { dollarsToCents } from "../../../lib/money";
import { requirePhotographer } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const form = await context.request.formData();
  const packageId = String(form.get("packageId") ?? "");
  const clientName = String(form.get("clientName") ?? "").trim();
  const clientEmail = String(form.get("clientEmail") ?? "").trim();
  const secondaryName = String(form.get("secondaryName") ?? "").trim() || undefined;
  const phone = String(form.get("phone") ?? "").trim() || undefined;
  const notes = String(form.get("notes") ?? "").trim() || undefined;
  const eventDateRaw = String(form.get("eventDate") ?? "");
  const override = String(form.get("packageTotalDollars") ?? "").trim();

  if (!packageId || !clientName || !clientEmail || !eventDateRaw) {
    return context.redirect("/app/jobs/new?error=Missing%20required%20fields");
  }

  const eventDate = new Date(`${eventDateRaw}T12:00:00`);
  if (Number.isNaN(eventDate.getTime())) {
    return context.redirect("/app/jobs/new?error=Invalid%20date");
  }

  try {
    const { jobId } = await createJobFromPackage(db, {
      workspaceId: workspace.id,
      packageId,
      clientName,
      clientEmail,
      secondaryName,
      phone,
      notes,
      eventDate,
      packageTotalCents: override ? dollarsToCents(Number(override)) : undefined,
    });
    return context.redirect(`/app/jobs/${jobId}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create job";
    return context.redirect(`/app/jobs/new?error=${encodeURIComponent(message)}`);
  }
};
