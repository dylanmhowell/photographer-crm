import type { Db } from "../db";
import { emailLog } from "../db/schema";
import type { AppEnv } from "./env";
import { createId } from "./id";
import { fetchWithTimeout } from "./security";
import { recordProposalEvent } from "./tracking";

function sanitizeResendTagValue(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256) || "unknown";
}

function sanitizeReplyTo(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[\r\n]/.test(trimmed) || !trimmed.includes("@")) {
    return undefined;
  }
  return trimmed;
}

export function resolveEmailReplyTo(
  explicit?: string | null,
  fallback?: string | null,
): string | undefined {
  return sanitizeReplyTo(explicit) ?? sanitizeReplyTo(fallback);
}

export type EmailAttachment = {
  filename: string;
  /** UTF-8 string or base64 content (when base64 = true) */
  content: string;
  contentType?: string;
};

function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export async function sendEmail(
  db: Db,
  env: AppEnv,
  opts: {
    workspaceId: string;
    jobId?: string;
    kind: string;
    to: string;
    subject: string;
    html: string;
    replyTo?: string | null;
    attachments?: EmailAttachment[];
  },
): Promise<{ id: string; providerMessageId: string | null; sent: boolean }> {
  let providerMessageId: string | null = null;
  let sent = false;

  if (!env.RESEND_API_KEY) {
    console.warn(
      `[email:${opts.kind}] skipped (no RESEND_API_KEY): ${opts.to} — ${opts.subject}`,
    );
  } else {
    const tags: { name: string; value: string }[] = [
      { name: "kind", value: sanitizeResendTagValue(opts.kind) },
    ];
    if (opts.jobId) {
      tags.push({ name: "job_id", value: sanitizeResendTagValue(opts.jobId) });
    }

    const replyTo = resolveEmailReplyTo(opts.replyTo, env.EMAIL_REPLY_TO);

    const res = await fetchWithTimeout("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [opts.to],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject: opts.subject,
        html: opts.html,
        tags,
        ...(opts.attachments?.length
          ? {
              attachments: opts.attachments.map((att) => ({
                filename: att.filename,
                content: utf8ToBase64(att.content),
                ...(att.contentType ? { content_type: att.contentType } : {}),
              })),
            }
          : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Resend failed: ${text}`);
    }

    sent = true;
    try {
      const payload = (await res.json()) as { id?: unknown };
      if (typeof payload?.id === "string" && payload.id.trim()) {
        providerMessageId = payload.id.trim();
      }
    } catch {
      // Response succeeded without JSON body; still log the email.
    }
  }

  const logId = createId();
  await db.insert(emailLog).values({
    id: logId,
    workspaceId: opts.workspaceId,
    jobId: opts.jobId,
    kind: opts.kind,
    toEmail: opts.to,
    subject: opts.subject,
    provider: "resend",
    providerMessageId,
  });

  if (opts.jobId) {
    try {
      await recordProposalEvent(db, {
        workspaceId: opts.workspaceId,
        jobId: opts.jobId,
        emailLogId: logId,
        type: "email_sent",
        metadata: {
          kind: opts.kind,
          subject: opts.subject,
          to: opts.to,
          sent,
        },
      });
    } catch (err) {
      console.error("Failed to log email_sent event", err);
    }
  }

  return { id: logId, providerMessageId, sent };
}
