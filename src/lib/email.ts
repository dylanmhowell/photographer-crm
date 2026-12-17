import type { AppEnv } from "./env";
import type { Db } from "../db";
import { emailLog } from "../db/schema";
import { createId } from "./id";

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
  },
) {
  if (!env.RESEND_API_KEY) {
    console.warn(`[email:${opts.kind}] skipped (no RESEND_API_KEY): ${opts.to} — ${opts.subject}`);
  } else {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [opts.to],
        subject: opts.subject,
        html: opts.html,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Resend failed: ${text}`);
    }
  }

  await db.insert(emailLog).values({
    id: createId(),
    workspaceId: opts.workspaceId,
    jobId: opts.jobId,
    kind: opts.kind,
    toEmail: opts.to,
    subject: opts.subject,
  });
}
