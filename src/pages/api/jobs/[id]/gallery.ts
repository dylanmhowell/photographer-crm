import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { jobs } from "../../../../db/schema";
import {
  fetchGalleryCoverImage,
  resolveGalleryProvider,
  sendGalleryReadyNotifications,
} from "../../../../lib/galleries";
import {
  computeCompletedPortalExpiry,
  getJobForWorkspace,
} from "../../../../lib/jobs";
import { requirePhotographer } from "../../../../lib/request";
import { sanitizePublicHttpsUrl } from "../../../../lib/security";

const galleryFormSchema = z.object({
  action: z.enum(["save", "share", "resend", "unshare", "remove"]),
  galleryProvider: z.string().trim().max(40).optional().default(""),
  galleryUrl: z.string().trim().max(2048).optional().default(""),
  galleryPassword: z.string().trim().max(120).optional().default(""),
  galleryDownloadPin: z.string().trim().max(64).optional().default(""),
  galleryCoverImageUrl: z.string().trim().max(2048).optional().default(""),
  galleryMessage: z.string().trim().max(2000).optional().default(""),
  galleryExpiresAt: z.string().trim().max(40).optional().default(""),
  galleryRequireFullPayment: z.boolean(),
  sendNotification: z.boolean(),
  markCompleted: z.boolean(),
  autoFetchCover: z.boolean(),
});

function parseDateInput(raw: string): Date | null | "invalid" {
  if (!raw) return null;
  // Accept YYYY-MM-DD (treat as end-of-day UTC so date doesn't shift backward) or ISO timestamp.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const parsed = new Date(`${raw}T23:59:59.000Z`);
    return Number.isNaN(parsed.getTime()) ? "invalid" : parsed;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? "invalid" : parsed;
}

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);
  const job = await getJobForWorkspace(db, workspace.id, jobId);
  if (!job) return context.redirect("/app/jobs");

  const form = await context.request.formData();
  const parsed = galleryFormSchema.safeParse({
    action: String(form.get("action") ?? "save"),
    galleryProvider: String(form.get("galleryProvider") ?? ""),
    galleryUrl: String(form.get("galleryUrl") ?? ""),
    galleryPassword: String(form.get("galleryPassword") ?? ""),
    galleryDownloadPin: String(form.get("galleryDownloadPin") ?? ""),
    galleryCoverImageUrl: String(form.get("galleryCoverImageUrl") ?? ""),
    galleryMessage: String(form.get("galleryMessage") ?? ""),
    galleryExpiresAt: String(form.get("galleryExpiresAt") ?? ""),
    galleryRequireFullPayment:
      form.get("galleryRequireFullPayment") === "on" ||
      form.get("galleryRequireFullPayment") === "true",
    sendNotification:
      form.get("sendNotification") === "on" ||
      form.get("sendNotification") === "true",
    markCompleted:
      form.get("markCompleted") === "on" ||
      form.get("markCompleted") === "true",
    autoFetchCover:
      form.get("autoFetchCover") === "on" ||
      form.get("autoFetchCover") === "true",
  });

  if (!parsed.success) {
    return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_invalid_url#gallery`);
  }

  const data = parsed.data;
  const now = new Date();

  if (data.action === "remove") {
    await db
      .update(jobs)
      .set({
        galleryProvider: null,
        galleryUrl: null,
        galleryPassword: null,
        galleryDownloadPin: null,
        galleryCoverImageUrl: null,
        galleryMessage: null,
        galleryExpiresAt: null,
        galleryRequireFullPayment: false,
        gallerySharedAt: null,
        galleryViewedAt: null,
        updatedAt: now,
      })
      .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));

    return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_removed#gallery`);
  }

  if (data.action === "unshare") {
    await db
      .update(jobs)
      .set({
        gallerySharedAt: null,
        updatedAt: now,
      })
      .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));

    return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_unshared#gallery`);
  }

  if (data.action === "resend") {
    if (!job.galleryUrl || !job.gallerySharedAt) {
      return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_not_ready#gallery`);
    }
    if (job.status === "cancelled") {
      return context.redirect(`/app/jobs/${safeJobId}?notice=job_cancelled#gallery`);
    }

    await sendGalleryReadyNotifications(db, env, {
      workspace,
      job,
    });
    return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_resent#gallery`);
  }

  // `save` or `share`
  if (job.status === "cancelled") {
    return context.redirect(`/app/jobs/${safeJobId}?notice=job_cancelled#gallery`);
  }

  const cleanUrl = sanitizePublicHttpsUrl(data.galleryUrl);
  if (!cleanUrl) {
    return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_invalid_url#gallery`);
  }

  let cleanCoverUrl: string | null = null;
  if (data.galleryCoverImageUrl) {
    cleanCoverUrl = sanitizePublicHttpsUrl(data.galleryCoverImageUrl);
    if (!cleanCoverUrl) {
      return context.redirect(
        `/app/jobs/${safeJobId}?notice=gallery_invalid_cover_url#gallery`,
      );
    }
  } else if (data.autoFetchCover) {
    cleanCoverUrl = await fetchGalleryCoverImage(cleanUrl);
  }

  const parsedExpiry = parseDateInput(data.galleryExpiresAt);
  if (parsedExpiry === "invalid") {
    return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_invalid_date#gallery`);
  }

  const provider = resolveGalleryProvider({
    explicit: data.galleryProvider || null,
    url: cleanUrl,
    workspaceDefault: workspace.defaultGalleryProvider,
  });

  const isSharing = data.action === "share";
  const nextSharedAt = isSharing ? (job.gallerySharedAt ?? now) : job.gallerySharedAt;
  const completingJob = isSharing && data.markCompleted && job.status === "booked";
  const nextStatus = completingJob ? "completed" : job.status;
  const nextTokenExpiresAt = completingJob
    ? (job.clientTokenExpiresAt ??
      computeCompletedPortalExpiry({ galleryExpiresAt: parsedExpiry }, now))
    : job.clientTokenExpiresAt;

  await db
    .update(jobs)
    .set({
      galleryProvider: provider,
      galleryUrl: cleanUrl,
      galleryPassword: data.galleryPassword || null,
      galleryDownloadPin: data.galleryDownloadPin || null,
      galleryCoverImageUrl: cleanCoverUrl,
      galleryMessage: data.galleryMessage || null,
      galleryExpiresAt: parsedExpiry,
      galleryRequireFullPayment: data.galleryRequireFullPayment,
      gallerySharedAt: nextSharedAt,
      clientTokenExpiresAt: nextTokenExpiresAt,
      status: nextStatus,
      updatedAt: now,
    })
    .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));

  if (isSharing) {
    if (data.sendNotification) {
      await sendGalleryReadyNotifications(db, env, {
        workspace,
        job: {
          ...job,
          galleryProvider: provider,
          galleryUrl: cleanUrl,
          galleryPassword: data.galleryPassword || null,
          galleryDownloadPin: data.galleryDownloadPin || null,
          galleryCoverImageUrl: cleanCoverUrl,
          galleryMessage: data.galleryMessage || null,
          galleryExpiresAt: parsedExpiry,
          galleryRequireFullPayment: data.galleryRequireFullPayment,
        },
      });
      return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_shared#gallery`);
    }
    return context.redirect(
      `/app/jobs/${safeJobId}?notice=gallery_shared_no_notify#gallery`,
    );
  }

  return context.redirect(`/app/jobs/${safeJobId}?notice=gallery_saved#gallery`);
};
