import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { jobs } from "../../../../db/schema";
import { isClientPortalExpired } from "../../../../lib/jobs";
import { getAppContext } from "../../../../lib/request";
import { checkRateLimit, getClientIp } from "../../../../lib/security";
import {
  isLikelyBotUserAgent,
  isWorkspaceOwnerRequest,
  recordPortalInteraction,
  recordProposalView,
  sanitizeUserAgent,
} from "../../../../lib/tracking";

const trackPayloadSchema = z.object({
  event: z.enum(["proposal_viewed", "contract_viewed", "sign_fallback_opened"]),
});

export const POST: APIRoute = async (context) => {
  const token = context.params.token;
  if (!token) return new Response(null, { status: 400 });

  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`portal:track:${ip}:${token}`, 60, 10 * 60_000);
  if (!rate.allowed) {
    return new Response(null, { status: 429 });
  }

  const userAgent = sanitizeUserAgent(context.request);
  if (isLikelyBotUserAgent(userAgent)) {
    return new Response(null, { status: 204 });
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return new Response(null, { status: 400 });
  }

  const parsed = trackPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(null, { status: 400 });
  }

  const { db, env } = await getAppContext(context);
  const job = await db.query.jobs.findFirst({
    where: eq(jobs.clientToken, token),
    columns: { id: true, workspaceId: true, clientTokenExpiresAt: true },
    with: { workspace: { columns: { ownerUserId: true } } },
  });
  if (!job || !job.workspace) {
    return new Response(null, { status: 404 });
  }
  if (isClientPortalExpired(job)) {
    return new Response(null, { status: 410 });
  }

  if (await isWorkspaceOwnerRequest(context, env, job.workspace.ownerUserId)) {
    return new Response(null, { status: 204 });
  }

  try {
    if (parsed.data.event === "proposal_viewed") {
      await recordProposalView(db, {
        workspaceId: job.workspaceId,
        jobId: job.id,
        ip,
        userAgent,
      });
    } else {
      await recordPortalInteraction(db, {
        workspaceId: job.workspaceId,
        jobId: job.id,
        type: parsed.data.event,
        ip,
        userAgent,
      });
    }
  } catch (err) {
    console.error("Failed to record proposal tracking event", {
      jobId: job.id,
      event: parsed.data.event,
      err,
    });
  }

  return new Response(null, { status: 204 });
};
