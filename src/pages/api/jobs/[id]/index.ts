import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import {
  assessJobDeletionRisk,
  getJobForWorkspace,
  inferActiveJobStatus,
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
    case "complete": {
      if (job.status === "cancelled") {
        return context.redirect(
          `/app/jobs/${safeJobId}?error=job_invalid_action#manage-job`,
        );
      }
      if (job.status !== "completed") {
        await db
          .update(jobs)
          .set({ status: "completed", updatedAt: now })
          .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));
      }
      return context.redirect(`/app/jobs/${safeJobId}?notice=job_completed`);
    }

    case "cancel": {
      if (job.status !== "cancelled") {
        await db
          .update(jobs)
          .set({ status: "cancelled", updatedAt: now })
          .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));
      }
      return context.redirect(
        `/app/jobs/${safeJobId}?notice=job_marked_cancelled`,
      );
    }

    case "reopen": {
      if (job.status !== "cancelled" && job.status !== "completed") {
        return context.redirect(
          `/app/jobs/${safeJobId}?error=job_invalid_action#manage-job`,
        );
      }
      const nextStatus = inferActiveJobStatus(job);
      await db
        .update(jobs)
        .set({ status: nextStatus, updatedAt: now })
        .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));
      return context.redirect(`/app/jobs/${safeJobId}?notice=job_reopened`);
    }

    case "delete": {
      const risk = assessJobDeletionRisk(job);
      if (risk.requiresStrongConfirmation) {
        const confirmText = String(form.get("confirmText") ?? "")
          .trim()
          .toUpperCase();
        const acknowledged = form.get("acknowledgeRisk") === "on";
        if (confirmText !== "DELETE" || !acknowledged) {
          return context.redirect(
            `/app/jobs/${safeJobId}?error=job_delete_confirm_required#delete-job`,
          );
        }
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
