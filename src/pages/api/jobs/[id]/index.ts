import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import {
  assessJobDeletionRisk,
  computeCompletedPortalExpiry,
  getJobForWorkspace,
  isStrongDeleteConfirmed,
  resolveJobStatusAction,
} from "../../../../lib/jobs";
import { requirePhotographer } from "../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const jobId = context.params.id;
  if (!jobId) {
    return context.redirect("/app/jobs");
  }

  const safeJobId = encodeURIComponent(jobId);
  const job = await getJobForWorkspace(db, workspace.id, jobId);
  if (!job) {
    return context.redirect("/app/jobs");
  }

  const form = await context.request.formData();
  const action = String(form.get("action") ?? "").trim();
  const now = new Date();

  switch (action) {
    case "complete":
    case "cancel":
    case "reopen": {
      const transition = resolveJobStatusAction(job, action);
      if (!transition.ok) {
        return context.redirect(
          `/app/jobs/${safeJobId}?error=${transition.error}#manage-job`,
        );
      }
      if (transition.changed) {
        const nextTokenExpiresAt =
          action === "complete"
            ? (job.clientTokenExpiresAt ?? computeCompletedPortalExpiry(job, now))
            : action === "reopen"
              ? null
              : job.clientTokenExpiresAt;
        await db
          .update(jobs)
          .set({
            status: transition.nextStatus,
            clientTokenExpiresAt: nextTokenExpiresAt,
            updatedAt: now,
          })
          .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));
      }
      const notice =
        action === "complete"
          ? "job_completed"
          : action === "cancel"
            ? "job_marked_cancelled"
            : "job_reopened";
      return context.redirect(`/app/jobs/${safeJobId}?notice=${notice}`);
    }

    case "set_portal_expiry": {
      const mode = String(form.get("mode") ?? "").trim();
      let nextExpiry: Date | null = job.clientTokenExpiresAt;
      if (mode === "expire_now") {
        nextExpiry = now;
      } else if (mode === "extend_90") {
        nextExpiry = new Date(now.getTime() + 90 * 86_400_000);
      } else if (mode === "clear") {
        nextExpiry = null;
      }
      await db
        .update(jobs)
        .set({ clientTokenExpiresAt: nextExpiry, updatedAt: now })
        .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));
      return context.redirect(`/app/jobs/${safeJobId}?notice=portal_expiry_updated`);
    }

    case "delete": {
      const risk = assessJobDeletionRisk(job);
      const confirmed = isStrongDeleteConfirmed(risk, {
        confirmText: String(form.get("confirmText") ?? ""),
        acknowledged: form.get("acknowledgeRisk") === "on",
      });
      if (!confirmed) {
        return context.redirect(
          `/app/jobs/${safeJobId}?error=job_delete_confirm_required#delete-job`,
        );
      }

      await db
        .delete(jobs)
        .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));

      return context.redirect("/app/jobs?notice=job_deleted");
    }

    default:
      return context.redirect(`/app/jobs/${safeJobId}`);
  }
};
