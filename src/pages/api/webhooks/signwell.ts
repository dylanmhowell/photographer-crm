import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { jobs } from "../../../db/schema";
import { sendSignedContractCopy } from "../../../lib/contracts";
import { getAppContext } from "../../../lib/request";
import {
  getSignWellDocument,
  isSignWellConfigured,
  type SignWellDocument,
  type SignWellWebhookPayload,
  verifySignWellWebhook,
} from "../../../lib/signwell";
import { recordProposalEvent } from "../../../lib/tracking";

function isRecipientSigned(doc: SignWellDocument, email: string): boolean {
  const recipient = doc.recipients?.find(
    (r) => r.email.toLowerCase() === email.toLowerCase(),
  );
  if (!recipient?.status) return false;
  const status = recipient.status.toLowerCase();
  return status === "signed" || status === "completed";
}

export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);

  // Fail closed: require both SIGNWELL_WEBHOOK_ID and SIGNWELL_API_KEY so we can always
  // verify authoritative document state from SignWell's API (SignWell's HMAC only signs type@time).
  if (!env.SIGNWELL_WEBHOOK_ID || !isSignWellConfigured(env)) {
    return new Response("SignWell webhook not configured", { status: 503 });
  }

  let payload: SignWellWebhookPayload;
  try {
    payload = (await context.request.json()) as SignWellWebhookPayload;
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  const ok = await verifySignWellWebhook(payload, env.SIGNWELL_WEBHOOK_ID);
  if (!ok) {
    return new Response("Invalid signature", { status: 401 });
  }

  const eventType = payload.event?.type;
  const webhookDoc = payload.data?.object;
  if (!webhookDoc?.id) {
    return new Response("OK", { status: 200 });
  }

  // Strictly match by stored signwellDocumentId — never trust unverified metadata.job_id alone.
  const job = await db.query.jobs.findFirst({
    where: eq(jobs.signwellDocumentId, webhookDoc.id),
    with: { client: true, workspace: true },
  });

  if (!job || job.status === "cancelled") {
    return new Response("OK", { status: 200 });
  }

  // Because SignWell's webhook HMAC signs only `${type}@${time}` (not the JSON body),
  // fetch the authoritative document state directly from SignWell's API before mutating state.
  let doc: SignWellDocument = webhookDoc;
  if (isSignWellConfigured(env)) {
    try {
      doc = await getSignWellDocument(env, job.signwellDocumentId!);
    } catch (err) {
      console.error("Failed to verify SignWell document state from API", err);
      return new Response("Verification error", { status: 502 });
    }
  }

  const related = payload.event?.related_signer;
  const now = new Date();
  const normalizedDocStatus = doc.status?.toLowerCase() ?? "";

  if (eventType === "document_signed" && related?.email) {
    const email = related.email.toLowerCase();
    const isClient = job.client?.email.toLowerCase() === email;
    const isPhotographer =
      job.workspace?.contactEmail?.toLowerCase() === email;
    const confirmedSigned =
      normalizedDocStatus === "completed" || isRecipientSigned(doc, email);

    if (isClient && confirmedSigned && !job.clientSignedAt) {
      const signerName = related.name || job.client?.name || "Client";
      await db
        .update(jobs)
        .set({
          clientSignedAt: now,
          clientSignatureName: signerName,
          signwellStatus: doc.status,
          status: job.status === "lead" ? "proposal" : job.status,
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id));

      try {
        await recordProposalEvent(db, {
          workspaceId: job.workspaceId,
          jobId: job.id,
          type: "contract_signed",
          metadata: { method: "signwell", signer: signerName },
          createdAt: now,
        });
      } catch (err) {
        console.error("Failed to log SignWell contract_signed event", err);
      }
    } else if (isPhotographer && confirmedSigned && !job.photographerSignedAt) {
      const nextStatus =
        job.status === "proposal" || job.status === "lead"
          ? "contract_signed"
          : job.status;
      await db
        .update(jobs)
        .set({
          photographerSignedAt: now,
          photographerSignatureName:
            related.name ||
            job.workspace?.photographerName ||
            job.workspace?.businessName ||
            "Photographer",
          signwellStatus: doc.status,
          status: nextStatus,
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id));
    } else if (doc.status) {
      await db
        .update(jobs)
        .set({ signwellStatus: doc.status, updatedAt: now })
        .where(eq(jobs.id, job.id));
    }
  } else if (
    eventType === "document_completed" &&
    normalizedDocStatus === "completed"
  ) {
    const recipientCount = doc.recipients?.length ?? 1;
    const dualParty = recipientCount > 1;
    const nextStatus =
      dualParty && (job.status === "proposal" || job.status === "lead")
        ? "contract_signed"
        : job.status === "lead"
          ? "proposal"
          : job.status;

    const wasUnsignedByClient = !job.clientSignedAt;
    const wasUnsignedByPhotographer = dualParty && !job.photographerSignedAt;
    const signerName = job.clientSignatureName ?? job.client?.name ?? "Client";
    const photographerSigName =
      job.photographerSignatureName ??
      job.workspace?.photographerName ??
      job.workspace?.businessName ??
      "Photographer";

    await db
      .update(jobs)
      .set({
        clientSignedAt: job.clientSignedAt ?? now,
        clientSignatureName: signerName,
        ...(dualParty
          ? {
              photographerSignedAt: job.photographerSignedAt ?? now,
              photographerSignatureName: photographerSigName,
            }
          : {}),
        signwellStatus: doc.status || "Completed",
        status: nextStatus,
        updatedAt: now,
      })
      .where(eq(jobs.id, job.id));

    if (wasUnsignedByClient) {
      try {
        await recordProposalEvent(db, {
          workspaceId: job.workspaceId,
          jobId: job.id,
          type: "contract_signed",
          metadata: { method: "signwell", signer: signerName },
          createdAt: now,
        });
      } catch (err) {
        console.error("Failed to log SignWell completed contract_signed event", err);
      }
    }

    if ((wasUnsignedByClient || wasUnsignedByPhotographer) && job.workspace && job.client) {
      await sendSignedContractCopy(db, env, {
        workspace: job.workspace,
        job: {
          ...job,
          client: job.client,
          clientSignedAt: job.clientSignedAt ?? now,
          clientSignatureName: signerName,
          photographerSignedAt: dualParty ? (job.photographerSignedAt ?? now) : job.photographerSignedAt,
          photographerSignatureName: dualParty
            ? photographerSigName
            : job.photographerSignatureName,
        },
        stage: "fully_executed",
      });
    }
  } else if (
    eventType === "document_declined" &&
    normalizedDocStatus === "declined"
  ) {
    await db
      .update(jobs)
      .set({
        signwellStatus: "Declined",
        updatedAt: now,
      })
      .where(eq(jobs.id, job.id));
  } else if (doc.status) {
    await db
      .update(jobs)
      .set({ signwellStatus: doc.status, updatedAt: now })
      .where(eq(jobs.id, job.id));
  }

  return new Response("OK", { status: 200 });
};
