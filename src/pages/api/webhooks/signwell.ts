import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { jobs } from "../../../db/schema";
import { getAppContext } from "../../../lib/request";
import {
  type SignWellWebhookPayload,
  verifySignWellWebhook,
} from "../../../lib/signwell";

export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);

  let payload: SignWellWebhookPayload;
  try {
    payload = (await context.request.json()) as SignWellWebhookPayload;
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  if (env.SIGNWELL_WEBHOOK_ID) {
    const ok = await verifySignWellWebhook(payload, env.SIGNWELL_WEBHOOK_ID);
    if (!ok) {
      return new Response("Invalid signature", { status: 401 });
    }
  } else {
    console.warn(
      "SIGNWELL_WEBHOOK_ID unset — accepting webhook without HMAC verify (dev only)",
    );
  }

  const eventType = payload.event?.type;
  const doc = payload.data?.object;
  if (!doc?.id) {
    return new Response("OK", { status: 200 });
  }

  const jobId = doc.metadata?.job_id;
  const job = jobId
    ? await db.query.jobs.findFirst({ where: eq(jobs.id, jobId) })
    : await db.query.jobs.findFirst({
        where: eq(jobs.signwellDocumentId, doc.id),
      });

  if (!job) {
    return new Response("OK", { status: 200 });
  }

  const related = payload.event?.related_signer;
  const now = new Date();

  if (eventType === "document_signed" && related?.email) {
    const client = await db.query.jobs.findFirst({
      where: eq(jobs.id, job.id),
      with: { client: true, workspace: true },
    });
    if (!client) return new Response("OK", { status: 200 });

    const email = related.email.toLowerCase();
    const isClient = client.client?.email.toLowerCase() === email;
    const isPhotographer =
      client.workspace?.contactEmail?.toLowerCase() === email;

    if (isClient && !job.clientSignedAt) {
      await db
        .update(jobs)
        .set({
          clientSignedAt: now,
          clientSignatureName: related.name || client.client?.name || "Client",
          signwellStatus: doc.status,
          status: job.status === "lead" ? "proposal" : job.status,
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id));
    } else if (isPhotographer && !job.photographerSignedAt) {
      const nextStatus =
        job.status === "proposal" || job.status === "lead"
          ? "contract_signed"
          : job.status;
      await db
        .update(jobs)
        .set({
          photographerSignedAt: now,
          photographerSignatureName:
            related.name || client.workspace?.businessName || "Photographer",
          signwellStatus: doc.status,
          status: nextStatus,
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id));
    } else {
      await db
        .update(jobs)
        .set({ signwellStatus: doc.status, updatedAt: now })
        .where(eq(jobs.id, job.id));
    }
  } else if (eventType === "document_completed") {
    const full = await db.query.jobs.findFirst({
      where: eq(jobs.id, job.id),
      with: { client: true, workspace: true },
    });
    if (!full) return new Response("OK", { status: 200 });

    const recipientCount = doc.recipients?.length ?? 1;
    const dualParty = recipientCount > 1;
    const nextStatus =
      dualParty && (full.status === "proposal" || full.status === "lead")
        ? "contract_signed"
        : full.status === "lead"
          ? "proposal"
          : full.status;

    await db
      .update(jobs)
      .set({
        clientSignedAt: full.clientSignedAt ?? now,
        clientSignatureName:
          full.clientSignatureName ?? full.client?.name ?? "Client",
        ...(dualParty
          ? {
              photographerSignedAt: full.photographerSignedAt ?? now,
              photographerSignatureName:
                full.photographerSignatureName ??
                full.workspace?.businessName ??
                "Photographer",
            }
          : {}),
        signwellStatus: doc.status || "Completed",
        status: nextStatus,
        updatedAt: now,
      })
      .where(eq(jobs.id, job.id));
  } else if (eventType === "document_declined") {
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
