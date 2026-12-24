import type { APIRoute } from "astro";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { clients, jobs, workspaces } from "../../../db/schema";
import {
  fetchGalleryCoverImage,
  resolveGalleryProvider,
  sendGalleryReadyNotifications,
} from "../../../lib/galleries";
import { getAppContext } from "../../../lib/request";
import { sanitizePublicHttpsUrl, timingSafeEqual } from "../../../lib/security";

const webhookSchema = z
  .object({
    jobId: z.string().trim().min(1).max(120).optional(),
    clientEmail: z.string().trim().max(254).pipe(z.email()).optional(),
    workspaceSlug: z.string().trim().min(1).max(120).optional(),
    galleryUrl: z.string().trim().min(1).max(2048),
    provider: z.string().trim().max(40).optional(),
    password: z.string().trim().max(120).optional(),
    downloadPin: z.string().trim().max(64).optional(),
    coverImageUrl: z.string().trim().max(2048).optional(),
    expiresAt: z.string().trim().max(40).optional(),
    message: z.string().trim().max(2000).optional(),
    requireFullPayment: z.boolean().optional(),
    /** Publish immediately on the client portal (default true). */
    share: z.boolean().optional().default(true),
    /**
     * Send Simple CRM email/SMS notification (default false so Pic-Time's
     * Zapier "Main Client Gallery Invite Sent" trigger doesn't double-email).
     */
    notify: z.boolean().optional().default(false),
    /** Mark a booked job as completed (default false). */
    markCompleted: z.boolean().optional().default(false),
  })
  .refine((d) => Boolean(d.jobId || d.clientEmail), {
    message: "Provide either jobId or clientEmail to match a job.",
  });

function extractSecret(request: Request): string | null {
  const auth = request.headers.get("authorization") ?? "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match?.[1]?.trim()) return match[1].trim();
  const headerSecret = request.headers.get("x-webhook-secret")?.trim();
  return headerSecret || null;
}

/**
 * Inbound gallery delivery webhook for automation bridges like Pic-Time via Zapier,
 * Make, or custom scripts from any gallery provider.
 */
export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);

  // Fail closed when GALLERY_WEBHOOK_SECRET is unset.
  if (!env.GALLERY_WEBHOOK_SECRET) {
    return Response.json(
      { ok: false, error: "Gallery webhook not configured" },
      { status: 503 },
    );
  }

  const provided = extractSecret(context.request);
  if (
    !provided ||
    !(await timingSafeEqual(provided, env.GALLERY_WEBHOOK_SECRET))
  ) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = webhookSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: "Invalid payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const data = parsed.data;
  const cleanUrl = sanitizePublicHttpsUrl(data.galleryUrl);
  if (!cleanUrl) {
    return Response.json(
      { ok: false, error: "galleryUrl must be a valid public https:// URL" },
      { status: 400 },
    );
  }

  let cleanCoverUrl: string | null = null;
  if (data.coverImageUrl) {
    cleanCoverUrl = sanitizePublicHttpsUrl(data.coverImageUrl);
    if (!cleanCoverUrl) {
      return Response.json(
        { ok: false, error: "coverImageUrl must be a valid public https:// URL" },
        { status: 400 },
      );
    }
  }

  let parsedExpiry: Date | null = null;
  if (data.expiresAt) {
    const raw = data.expiresAt;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw)
      ? new Date(`${raw}T23:59:59.000Z`)
      : new Date(raw);
    if (Number.isNaN(d.getTime())) {
      return Response.json(
        { ok: false, error: "Invalid expiresAt date" },
        { status: 400 },
      );
    }
    parsedExpiry = d;
  }

  // Resolve target workspace if slug provided
  let workspaceFilterId: string | null = null;
  if (data.workspaceSlug) {
    const ws = await db.query.workspaces.findFirst({
      where: eq(workspaces.slug, data.workspaceSlug),
      columns: { id: true },
    });
    if (!ws) {
      return Response.json(
        { ok: false, error: "Workspace not found" },
        { status: 404 },
      );
    }
    workspaceFilterId = ws.id;
  }

  let job = null;
  if (data.jobId) {
    job = await db.query.jobs.findFirst({
      where: workspaceFilterId
        ? and(eq(jobs.id, data.jobId), eq(jobs.workspaceId, workspaceFilterId))
        : eq(jobs.id, data.jobId),
      with: { client: true, package: true, payments: true, workspace: true },
    });
  } else if (data.clientEmail) {
    const normalizedEmail = data.clientEmail.toLowerCase();
    const matchedClients = await db
      .select({ id: clients.id })
      .from(clients)
      .where(
        workspaceFilterId
          ? and(
              eq(clients.workspaceId, workspaceFilterId),
              sql`(lower(${clients.email}) = ${normalizedEmail} OR lower(${clients.secondaryEmail}) = ${normalizedEmail})`,
            )
          : sql`(lower(${clients.email}) = ${normalizedEmail} OR lower(${clients.secondaryEmail}) = ${normalizedEmail})`,
      );

    const matchedIds = matchedClients.map((c) => c.id);
    if (matchedIds.length > 0) {
      job =
        (await db.query.jobs.findFirst({
          where: and(inArray(jobs.clientId, matchedIds), ne(jobs.status, "cancelled")),
          orderBy: [desc(jobs.eventDate)],
          with: { client: true, package: true, payments: true, workspace: true },
        })) ?? null;
    }
  }

  if (!job || !job.workspace) {
    return Response.json(
      { ok: false, error: "Matching job not found" },
      { status: 404 },
    );
  }
  if (job.status === "cancelled") {
    return Response.json(
      { ok: false, error: "Job is cancelled" },
      { status: 409 },
    );
  }

  // Only fetch Open Graph cover image after confirming the job exists and is active.
  if (!cleanCoverUrl) {
    cleanCoverUrl = await fetchGalleryCoverImage(cleanUrl);
  }

  const provider = resolveGalleryProvider({
    explicit: data.provider ?? null,
    url: cleanUrl,
    workspaceDefault: job.workspace.defaultGalleryProvider,
  });

  const now = new Date();
  const nextSharedAt = data.share ? (job.gallerySharedAt ?? now) : job.gallerySharedAt;
  const nextStatus =
    data.share && data.markCompleted && job.status === "booked"
      ? "completed"
      : job.status;
  const nextRequireFullPayment =
    data.requireFullPayment ?? job.galleryRequireFullPayment;

  await db
    .update(jobs)
    .set({
      galleryProvider: provider,
      galleryUrl: cleanUrl,
      galleryPassword:
        data.password !== undefined ? data.password || null : job.galleryPassword,
      galleryDownloadPin:
        data.downloadPin !== undefined
          ? data.downloadPin || null
          : job.galleryDownloadPin,
      galleryCoverImageUrl: cleanCoverUrl ?? job.galleryCoverImageUrl,
      galleryMessage:
        data.message !== undefined ? data.message || null : job.galleryMessage,
      galleryExpiresAt:
        data.expiresAt !== undefined ? parsedExpiry : job.galleryExpiresAt,
      galleryRequireFullPayment: nextRequireFullPayment,
      gallerySharedAt: nextSharedAt,
      status: nextStatus,
      updatedAt: now,
    })
    .where(eq(jobs.id, job.id));

  let notifications = { emailsSent: 0, smsSent: 0 };
  if (data.share && data.notify) {
    notifications = await sendGalleryReadyNotifications(db, env, {
      workspace: job.workspace,
      job: {
        ...job,
        galleryProvider: provider,
        galleryUrl: cleanUrl,
        galleryPassword:
          data.password !== undefined ? data.password || null : job.galleryPassword,
        galleryDownloadPin:
          data.downloadPin !== undefined
            ? data.downloadPin || null
            : job.galleryDownloadPin,
        galleryCoverImageUrl: cleanCoverUrl ?? job.galleryCoverImageUrl,
        galleryMessage:
          data.message !== undefined ? data.message || null : job.galleryMessage,
        galleryExpiresAt:
          data.expiresAt !== undefined ? parsedExpiry : job.galleryExpiresAt,
        galleryRequireFullPayment: nextRequireFullPayment,
      },
    });
  }

  const portalUrl = new URL(
    `/c/${encodeURIComponent(job.clientToken)}#gallery`,
    env.APP_URL,
  ).toString();

  return Response.json({
    ok: true,
    jobId: job.id,
    provider,
    shared: Boolean(nextSharedAt),
    notified: notifications.emailsSent > 0 || notifications.smsSent > 0,
    notifications,
    coverImageUrl: cleanCoverUrl ?? job.galleryCoverImageUrl,
    portalUrl,
  });
};
