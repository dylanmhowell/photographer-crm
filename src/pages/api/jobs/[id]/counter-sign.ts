import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import { requirePhotographer } from "../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const form = await context.request.formData();
  const signatureName = String(form.get("signatureName") ?? "").trim();
  if (!signatureName) {
    return context.redirect(`/app/jobs/${jobId}?notice=Signature%20name%20required`);
  }

  const job = await db.query.jobs.findFirst({
    where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)),
  });
  if (!job || !job.clientSignedAt) {
    return context.redirect("/app/jobs");
  }

  const nextStatus =
    job.status === "proposal" || job.status === "lead" ? "contract_signed" : job.status;

  await db
    .update(jobs)
    .set({
      photographerSignedAt: new Date(),
      photographerSignatureName: signatureName,
      status: nextStatus,
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, jobId));

  return context.redirect(`/app/jobs/${jobId}?notice=Counter-signed`);
};
