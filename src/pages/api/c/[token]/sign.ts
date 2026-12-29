import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { jobs } from "../../../../db/schema";
import { getJobByClientToken } from "../../../../lib/jobs";
import { isAwaitingProposalSelection } from "../../../../lib/proposals";
import { getAppContext } from "../../../../lib/request";
import {
  checkRateLimit,
  getClientIp,
  sha256Hex,
} from "../../../../lib/security";
import { recordProposalEvent } from "../../../../lib/tracking";

const signatureSchema = z.string().trim().min(1).max(120);

export const POST: APIRoute = async (context) => {
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);

  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`portal:sign:${ip}:${token}`, 10, 10 * 60_000);
  if (!rate.allowed) {
    return context.redirect(`/c/${safeToken}?notice=rate_limited`);
  }

  const { db } = await getAppContext(context);
  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });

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

  await db
    .update(jobs)
    .set({
      clientSignedAt: new Date(),
      clientSignatureName: parsed.data,
      clientSignatureIp: ip,
      clientSignatureUserAgent: userAgent,
      clientSignatureContractHash: contractHash,
      status: job.status === "lead" ? "proposal" : job.status,
      updatedAt: new Date(),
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

  return context.redirect(`/c/${safeToken}?notice=contract_signed`);
};
