import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { jobs } from "../../../../../db/schema";
import { requirePhotographer } from "../../../../../lib/request";
import { isAllowedRedirectUrl } from "../../../../../lib/security";
import {
  getSignWellDocument,
  isSignWellConfigured,
  recipientSigningUrl,
  SIGNWELL_ALLOWED_HOSTS,
} from "../../../../../lib/signwell";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);

  if (!isSignWellConfigured(env)) {
    return context.redirect(
      `/app/jobs/${safeJobId}?notice=signwell_not_configured`,
    );
  }

  const job = await db.query.jobs.findFirst({
    where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)),
  });
  if (!job) {
    return context.redirect("/app/jobs");
  }
  if (job.status === "cancelled") {
    return context.redirect(`/app/jobs/${safeJobId}?notice=job_cancelled`);
  }
  if (!job.signwellDocumentId) {
    return context.redirect(`/app/jobs/${safeJobId}?notice=signwell_no_document`);
  }
  if (job.photographerSignedAt) {
    return context.redirect(
      `/app/jobs/${safeJobId}?notice=already_counter_signed`,
    );
  }

  const signerEmail = workspace.contactEmail?.trim() || user.email;
  if (!signerEmail) {
    return context.redirect(
      `/app/jobs/${safeJobId}?notice=signwell_missing_contact_email`,
    );
  }

  try {
    const doc = await getSignWellDocument(env, job.signwellDocumentId);
    const url = recipientSigningUrl(doc, signerEmail);
    if (!url || !isAllowedRedirectUrl(url, SIGNWELL_ALLOWED_HOSTS)) {
      return context.redirect(
        `/app/jobs/${safeJobId}?notice=signwell_no_signing_link`,
      );
    }
    return context.redirect(url);
  } catch (err) {
    console.error("SignWell photographer sign failed", err);
    return context.redirect(`/app/jobs/${safeJobId}?notice=signwell_error`);
  }
};
