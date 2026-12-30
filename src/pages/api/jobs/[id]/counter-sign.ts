import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { jobs } from "../../../../db/schema";
import { sendSignedContractCopy } from "../../../../lib/contracts";
import { requirePhotographer } from "../../../../lib/request";

const signatureSchema = z.string().trim().min(1).max(120);

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);

  const form = await context.request.formData();
  const parsedName = signatureSchema.safeParse(String(form.get("signatureName") ?? ""));
  if (!parsedName.success) {
    return context.redirect(`/app/jobs/${safeJobId}?notice=signature_required`);
  }

  const job = await db.query.jobs.findFirst({
    where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)),
    with: { client: true },
  });
  if (!job || !job.clientSignedAt) {
    return context.redirect("/app/jobs");
  }
  if (job.status === "cancelled") {
    return context.redirect(`/app/jobs/${safeJobId}?notice=job_cancelled`);
  }
  if (job.photographerSignedAt) {
    return context.redirect(
      `/app/jobs/${safeJobId}?notice=already_counter_signed`,
    );
  }

  const nextStatus =
    job.status === "proposal" || job.status === "lead"
      ? "contract_signed"
      : job.status;

  const signedAt = new Date();
  await db
    .update(jobs)
    .set({
      photographerSignedAt: signedAt,
      photographerSignatureName: parsedName.data,
      status: nextStatus,
      updatedAt: signedAt,
    })
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)));

  if (job.client) {
    await sendSignedContractCopy(db, env, {
      workspace,
      job: {
        ...job,
        client: job.client,
        photographerSignedAt: signedAt,
        photographerSignatureName: parsedName.data,
      },
      stage: "fully_executed",
    });
  }

  return context.redirect(`/app/jobs/${safeJobId}?notice=counter_signed`);
};
