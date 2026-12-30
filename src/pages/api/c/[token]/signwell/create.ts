import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { jobs } from "../../../../../db/schema";
import {
  getJobByClientToken,
  isClientPortalExpired,
} from "../../../../../lib/jobs";
import { isAwaitingProposalSelection } from "../../../../../lib/proposals";
import { getAppContext } from "../../../../../lib/request";
import {
  checkEdgeRateLimit,
  getClientIp,
  isAllowedRedirectUrl,
} from "../../../../../lib/security";
import {
  createSignWellDocument,
  getSignWellDocument,
  isSignWellConfigured,
  recipientSigningUrl,
  SIGNWELL_ALLOWED_HOSTS,
} from "../../../../../lib/signwell";
import {
  isWorkspaceOwnerRequest,
  recordProposalEvent,
  sanitizeUserAgent,
} from "../../../../../lib/tracking";

export const POST: APIRoute = async (context) => {
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);

  const ip = getClientIp(context.request);
  const { db, env, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(
    kv,
    `portal:signwell:${ip}:${token}`,
    10,
    10 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect(`/c/${safeToken}?notice=rate_limited`);
  }

  const job = await getJobByClientToken(db, token);

  if (!job || !job.workspace || !job.client) {
    return new Response("Not found", { status: 404 });
  }
  if (isClientPortalExpired(job)) {
    return new Response("Link expired", { status: 410 });
  }

  if (job.status === "cancelled") {
    return context.redirect(`/c/${safeToken}?notice=job_cancelled`);
  }
  if (job.status === "completed") {
    return context.redirect(`/c/${safeToken}?notice=job_completed`);
  }

  if (isAwaitingProposalSelection(job)) {
    return context.redirect(`/c/${safeToken}?notice=proposal_package_required`);
  }

  if (job.clientSignedAt) {
    return context.redirect(`/c/${safeToken}?notice=contract_already_signed`);
  }

  if (!isSignWellConfigured(env)) {
    return context.redirect(`/c/${safeToken}?notice=signwell_not_configured`);
  }

  if (!job.contractBody?.trim()) {
    return context.redirect(`/c/${safeToken}?notice=contract_empty`);
  }

  const studioName = job.workspace.businessName?.trim() || job.workspace.name;
  const redirectUrl = new URL(
    `/c/${safeToken}?notice=signwell_received`,
    env.APP_URL,
  ).toString();
  const declineRedirectUrl = new URL(
    `/c/${safeToken}?notice=signwell_declined`,
    env.APP_URL,
  ).toString();

  try {
    let documentId = job.signwellDocumentId;
    let signingUrl: string | null = null;

    if (documentId) {
      const existing = await getSignWellDocument(env, documentId);
      signingUrl = recipientSigningUrl(existing, job.client.email);
      if (!signingUrl) {
        documentId = null;
      }
    }

    if (!documentId) {
      const photographerEmail = job.workspace.contactEmail?.trim();
      const photographer = photographerEmail
        ? {
            email: photographerEmail,
            name: job.workspace.photographerName?.trim() || studioName,
          }
        : null;

      const created = await createSignWellDocument(env, {
        name: job.title,
        studioName,
        contractBody: job.contractBody,
        jobId: job.id,
        client: {
          name: job.client.name,
          email: job.client.email,
        },
        photographer,
        redirectUrl,
        declineRedirectUrl,
      });

      documentId = created.id;
      signingUrl = recipientSigningUrl(created, job.client.email);

      await db
        .update(jobs)
        .set({
          signwellDocumentId: created.id,
          signwellStatus: created.status,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
    }

    if (!signingUrl || !isAllowedRedirectUrl(signingUrl, SIGNWELL_ALLOWED_HOSTS)) {
      return context.redirect(`/c/${safeToken}?notice=signwell_open_failed`);
    }

    try {
      const isOwner = await isWorkspaceOwnerRequest(
        context,
        env,
        job.workspace.ownerUserId,
      );
      if (!isOwner) {
        await recordProposalEvent(db, {
          workspaceId: job.workspaceId,
          jobId: job.id,
          type: "signwell_started",
          metadata: { documentId },
          ip,
          userAgent: sanitizeUserAgent(context.request),
        });
      }
    } catch (err) {
      console.error("Failed to log signwell_started event", err);
    }

    return context.redirect(signingUrl);
  } catch (err) {
    console.error("SignWell create failed", err);
    return context.redirect(`/c/${safeToken}?notice=signwell_error`);
  }
};
