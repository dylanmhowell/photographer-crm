import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import { isGalleryLockedByPayment } from "../../../../lib/galleries";
import {
  getJobByClientToken,
  isClientPortalExpired,
} from "../../../../lib/jobs";
import { getAppContext } from "../../../../lib/request";
import { checkRateLimit, getClientIp, sanitizePublicHttpsUrl } from "../../../../lib/security";

/**
 * Tracked client portal redirect to the external image gallery (Pic-Time, Pixieset, etc.).
 * Enforces payment gating when enabled and records when the client opened their gallery.
 */
export const GET: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const rl = checkRateLimit(`client-gallery:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    return new Response("Too many requests", {
      status: 429,
      headers: { "Retry-After": String(rl.retryAfterSeconds) },
    });
  }

  const { db } = await getAppContext(context);
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);
  const job = await getJobByClientToken(db, token);

  if (!job || job.status === "cancelled" || !job.gallerySharedAt || !job.galleryUrl) {
    return new Response("Gallery not available", { status: 404 });
  }
  if (isClientPortalExpired(job)) {
    return new Response("Gallery link expired", { status: 410 });
  }

  if (isGalleryLockedByPayment(job)) {
    return context.redirect(`/c/${safeToken}?notice=gallery_locked#payment`);
  }

  const safeUrl = sanitizePublicHttpsUrl(job.galleryUrl);
  if (!safeUrl) {
    return new Response("Gallery link unavailable", { status: 404 });
  }

  const now = new Date();
  await db
    .update(jobs)
    .set({
      galleryViewedAt: now,
      updatedAt: now,
    })
    .where(eq(jobs.id, job.id));

  return new Response(null, {
    status: 302,
    headers: {
      Location: safeUrl,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
};
