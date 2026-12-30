import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { jobs } from "../../../../db/schema";
import { sendSignedContractCopy } from "../../../../lib/contracts";
import {
  getJobByClientToken,
  isClientPortalExpired,
} from "../../../../lib/jobs";
import { isAwaitingProposalSelection } from "../../../../lib/proposals";
import { getAppContext } from "../../../../lib/request";
import {
  checkEdgeRateLimit,
  getClientIp,
  sha256Hex,
} from "../../../../lib/security";
import { recordProposalEvent } from "../../../../lib/tracking";

const signatureSchema = z.string().trim().min(1).max(120);

export const POST: APIRoute = async (context) => {
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);

  const ip = getClientIp(context.request);
  const { db, env, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(
    kv,
    `portal:sign:${ip}:${token}`,
    10,
    10 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect(`/c/${safeToken}?notice=rate_limited`);
  }

  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });
  if (isClientPortalExpired(job)) return new Response("Link expired", { status: 410 });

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

  const form = await context.request.formData();
  const parsed = signatureSchema.safeParse(String(form.get("signatureName") ?? ""));
  if (!parsed.success) {
    return context.redirect(`/c/${safeToken}?notice=signature_required`);
  }

  const userAgent =
    context.request.headers.get("user-agent")?.trim().slice(0, 512) || null;
  const contractHash = await sha256Hex(job.contractBody ?? "");

  const signedAt = new Date();
  await db
    .update(jobs)
    .set({
      clientSignedAt: signedAt,
      clientSignatureName: parsed.data,
      clientSignatureIp: ip,
      clientSignatureUserAgent: userAgent,
      clientSignatureContractHash: contractHash,
      status: job.status === "lead" ? "proposal" : job.status,
      updatedAt: signedAt,
    })
    .where(eq(jobs.id, job.id));

  try {
    await recordProposalEvent(db, {
      workspaceId: job.workspaceId,
      jobId: job.id,
      type: "contract_signed",
      metadata: { method: "typed", signer: parsed.data },
      ip,
      userAgent,
    });
  } catch (err) {
    console.error("Failed to log contract_signed event", err);
  }

  if (job.workspace && job.client) {
    await sendSignedContractCopy(db, env, {
      workspace: job.workspace,
      job: {
        ...job,
        client: job.client,
        clientSignedAt: signedAt,
        clientSignatureName: parsed.data,
        clientSignatureIp: ip,
        clientSignatureContractHash: contractHash,
      },
      stage: "client_signed",
    });
  }

  return context.redirect(`/c/${safeToken}?notice=contract_signed`);
};
