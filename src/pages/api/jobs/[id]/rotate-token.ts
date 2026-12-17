import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import { createClientToken } from "../../../../lib/id";
import { requirePhotographer } from "../../../../lib/request";

/** Rotate a job's public client portal token (revokes the old share link). */
export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);

  const [updated] = await db
    .update(jobs)
    .set({
      clientToken: createClientToken(),
      updatedAt: new Date(),
    })
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)))
    .returning({ id: jobs.id });

  if (!updated) {
    return context.redirect("/app/jobs");
  }

  return context.redirect(`/app/jobs/${safeJobId}?notice=link_rotated`);
};
