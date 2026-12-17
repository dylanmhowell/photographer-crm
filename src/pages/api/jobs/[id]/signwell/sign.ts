import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { jobs } from "../../../../../db/schema";
import { requirePhotographer } from "../../../../../lib/request";
import {
  getSignWellDocument,
  isSignWellConfigured,
  recipientSigningUrl,
} from "../../../../../lib/signwell";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  if (!isSignWellConfigured(env)) {
    return context.redirect(`/app/jobs/${jobId}?notice=SignWell%20not%20configured`);
  }

  const job = await db.query.jobs.findFirst({
    where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)),
  });
  if (!job?.signwellDocumentId) {
    return context.redirect(`/app/jobs/${jobId}?notice=No%20SignWell%20document%20yet`);
  }
  if (job.photographerSignedAt) {
    return context.redirect(`/app/jobs/${jobId}?notice=Already%20counter-signed`);
  }

  const signerEmail = workspace.contactEmail?.trim() || user.email;
  if (!signerEmail) {
    return context.redirect(
      `/app/jobs/${jobId}?notice=Set%20contact%20email%20in%20Settings%20first`,
    );
  }

  try {
    const doc = await getSignWellDocument(env, job.signwellDocumentId);
    const url = recipientSigningUrl(doc, signerEmail);
    if (!url) {
      return context.redirect(
        `/app/jobs/${jobId}?notice=No%20signing%20link%20for%20your%20email`,
      );
    }
    return context.redirect(url);
  } catch (err) {
    console.error("SignWell photographer sign failed", err);
    return context.redirect(`/app/jobs/${jobId}?notice=SignWell%20error`);
  }
};
