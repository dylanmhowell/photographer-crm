import type { APIRoute } from "astro";
import { eq, sql } from "drizzle-orm";
import { emailLog, type ProposalEventType } from "../../../db/schema";
import { getAppContext } from "../../../lib/request";
import {
  parseResendEventDate,
  type ResendWebhookPayload,
  verifyResendWebhook,
} from "../../../lib/resend";
import { recordProposalEvent } from "../../../lib/tracking";

const TRACKED_EVENTS = new Map<string, ProposalEventType>([
  ["email.delivered", "email_delivered"],
  ["email.opened", "email_opened"],
  ["email.clicked", "email_clicked"],
  ["email.bounced", "email_bounced"],
]);

export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);

  // Fail closed: never process unauthenticated webhooks when RESEND_WEBHOOK_SECRET is unset.
  if (!env.RESEND_WEBHOOK_SECRET) {
    return new Response("Resend webhook not configured", { status: 503 });
  }

  const rawBody = await context.request.text();
  const svixId = context.request.headers.get("svix-id");
  const svixTimestamp = context.request.headers.get("svix-timestamp");
  const svixSignature = context.request.headers.get("svix-signature");

  const valid = await verifyResendWebhook({
    rawBody,
    svixId,
    svixTimestamp,
    svixSignature,
    secret: env.RESEND_WEBHOOK_SECRET,
  });
  if (!valid) {
    return new Response("Invalid signature", { status: 401 });
  }

  let payload: ResendWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as ResendWebhookPayload;
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  const eventType = payload.type ? TRACKED_EVENTS.get(payload.type) : undefined;
  const emailId = payload.data?.email_id?.trim();
  if (!eventType || !emailId) {
    return new Response("OK", { status: 200 });
  }

  // Strictly match by stored providerMessageId (Resend email_id).
  const loggedEmail = await db.query.emailLog.findFirst({
    where: eq(emailLog.providerMessageId, emailId),
  });
  if (!loggedEmail) {
    return new Response("OK", { status: 200 });
  }

  const click = payload.data?.click;
  const open = payload.data?.open;
  const eventTime = parseResendEventDate(
    click?.timestamp ?? open?.timestamp ?? payload.created_at,
  );
  const ip = (click?.ipAddress ?? open?.ipAddress)?.trim().slice(0, 64) || null;
  const userAgent =
    (click?.userAgent ?? open?.userAgent)?.trim().slice(0, 512) || null;
  const link = click?.link?.trim().slice(0, 2048) || undefined;
  const providerEventId = svixId ? `resend:${svixId}` : null;

  if (loggedEmail.jobId) {
    const result = await recordProposalEvent(db, {
      workspaceId: loggedEmail.workspaceId,
      jobId: loggedEmail.jobId,
      emailLogId: loggedEmail.id,
      type: eventType,
      providerEventId,
      metadata: {
        kind: loggedEmail.kind,
        subject: loggedEmail.subject,
        ...(link ? { link } : {}),
      },
      ip,
      userAgent,
      createdAt: eventTime,
    });

    // Idempotency: if Resend retried an already-processed svix-id, don't double-count.
    if (!result.recorded) {
      return new Response("OK", { status: 200 });
    }
  }

  if (eventType === "email_delivered") {
    await db
      .update(emailLog)
      .set({
        deliveredAt: sql`COALESCE(${emailLog.deliveredAt}, ${eventTime})`,
      })
      .where(eq(emailLog.id, loggedEmail.id));
  } else if (eventType === "email_opened") {
    await db
      .update(emailLog)
      .set({
        firstOpenedAt: sql`COALESCE(${emailLog.firstOpenedAt}, ${eventTime})`,
        lastOpenedAt: eventTime,
        openCount: sql`${emailLog.openCount} + 1`,
      })
      .where(eq(emailLog.id, loggedEmail.id));
  } else if (eventType === "email_clicked") {
    await db
      .update(emailLog)
      .set({
        firstClickedAt: sql`COALESCE(${emailLog.firstClickedAt}, ${eventTime})`,
        lastClickedAt: eventTime,
        clickCount: sql`${emailLog.clickCount} + 1`,
      })
      .where(eq(emailLog.id, loggedEmail.id));
  } else if (eventType === "email_bounced") {
    await db
      .update(emailLog)
      .set({
        bouncedAt: sql`COALESCE(${emailLog.bouncedAt}, ${eventTime})`,
      })
      .where(eq(emailLog.id, loggedEmail.id));
  }

  return new Response("OK", { status: 200 });
};
