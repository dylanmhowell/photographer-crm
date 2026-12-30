import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import { createClientToken } from "../../../../lib/id";
import {
  computeCompletedPortalExpiry,
  isClientPortalExpired,
} from "../../../../lib/jobs";
import { recordSecurityEvent } from "../../../../lib/mfa";
import { requirePhotographer } from "../../../../lib/request";

/** Rotate a job's public client portal token (revokes the old share link). */
export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);

  const existing = await db.query.jobs.findFirst({
    where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)),
    columns: {
      id: true,
      status: true,
      clientTokenExpiresAt: true,
      galleryExpiresAt: true,
    },
  });

  if (!existing) {
    return context.redirect("/app/jobs");
  }

  const now = new Date();
  // If the link had expired, rotating it re-grants access (90d for completed jobs, open for active jobs).
  const nextExpiry = isClientPortalExpired(existing, now)
    ? existing.status === "completed"
      ? computeCompletedPortalExpiry(existing, now)
      : null
    : existing.clientTokenExpiresAt;

  await db
    .update(jobs)
    .set({
      clientToken: createClientToken(),
      clientTokenExpiresAt: nextExpiry,
      updatedAt: now,
    })
    .where(and(eq(jobs.id, existing.id), eq(jobs.workspaceId, workspace.id)));

  await recordSecurityEvent(db, {
    workspaceId: workspace.id,
    userId: user.id,
    type: "token_rotated",
    request: context.request,
    metadata: { jobId: existing.id },
  });

  return context.redirect(`/app/jobs/${safeJobId}?notice=link_rotated`);
};
