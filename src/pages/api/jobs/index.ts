import type { APIRoute } from "astro";
import { z } from "zod";
import { createJobFromPackage } from "../../../lib/jobs";
import { dollarsToCents } from "../../../lib/money";
import { requirePhotographer } from "../../../lib/request";

const createJobSchema = z.object({
  packageId: z.string().trim().min(1).max(64),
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
});

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const form = await context.request.formData();
  const parsed = createJobSchema.safeParse({
    packageId: String(form.get("packageId") ?? ""),
    existingClientId: String(form.get("existingClientId") ?? "").trim() || undefined,
    clientName: String(form.get("clientName") ?? ""),
    clientEmail: String(form.get("clientEmail") ?? ""),
    secondaryName: String(form.get("secondaryName") ?? "").trim() || undefined,
    secondaryEmail: String(form.get("secondaryEmail") ?? "").trim() || undefined,
    phone: String(form.get("phone") ?? "").trim() || undefined,
    notes: String(form.get("notes") ?? "").trim() || undefined,
    eventDateRaw: String(form.get("eventDate") ?? "").trim(),
    override: String(form.get("packageTotalDollars") ?? "").trim() || undefined,
  });

  if (!parsed.success) {
    const firstPath = parsed.error.issues[0]?.path[0];
    if (firstPath === "eventDateRaw") {
      return context.redirect("/app/jobs/new?error=invalid_date");
    }
    return context.redirect("/app/jobs/new?error=missing_fields");
  }

  const {
    packageId,
    existingClientId,
    clientName,
    clientEmail,
    secondaryName,
    secondaryEmail,
    phone,
    notes,
    eventDateRaw,
    override,
  } = parsed.data;

  const eventDate = new Date(`${eventDateRaw}T12:00:00Z`);
  if (Number.isNaN(eventDate.getTime())) {
    return context.redirect("/app/jobs/new?error=invalid_date");
  }

  let packageTotalCents: number | undefined;
  if (override !== undefined) {
    const dollars = Number(override);
    if (!Number.isFinite(dollars) || dollars < 0 || dollars > 1_000_000) {
      return context.redirect("/app/jobs/new?error=invalid_amount");
    }
    packageTotalCents = dollarsToCents(dollars);
  }

  try {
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
    });
    return context.redirect(`/app/jobs/${encodeURIComponent(jobId)}`);
  } catch (error) {
    console.error("Failed to create job", error);
    return context.redirect("/app/jobs/new?error=job_create_failed");
  }
};
