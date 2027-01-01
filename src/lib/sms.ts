import type { Db } from "../db";
import { emailLog } from "../db/schema";
import type { AppEnv } from "./env";
import { createId } from "./id";
import { fetchWithTimeout } from "./security";

export function isTwilioConfigured(env: AppEnv): boolean {
  return Boolean(
    env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER,
  );
}

/** Best-effort normalize to E.164 for US-centric studios; returns null if unusable. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("+")) {
    const digits = trimmed.slice(1).replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export async function sendSms(
  db: Db,
  env: AppEnv,
  opts: {
    workspaceId: string;
    jobId?: string;
    kind: string;
    to: string;
    body: string;
  },
): Promise<{ sent: boolean; skippedReason?: string }> {
  const to = normalizePhone(opts.to);
  if (!to) {
    console.warn(`[sms:${opts.kind}] skipped (invalid phone): ${opts.to}`);
    return { sent: false, skippedReason: "invalid_phone" };
  }

  if (!isTwilioConfigured(env)) {
    console.warn(`[sms:${opts.kind}] skipped (Twilio not configured): ${to}`);
    return { sent: false, skippedReason: "not_configured" };
  }

  const accountSid = env.TWILIO_ACCOUNT_SID!;
  const auth = btoa(`${accountSid}:${env.TWILIO_AUTH_TOKEN}`);
  const params = new URLSearchParams({
    To: to,
    From: env.TWILIO_FROM_NUMBER!,
    Body: opts.body,
  });

  const res = await fetchWithTimeout(
    `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    },
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Twilio failed: ${text}`);
  }

  await db.insert(emailLog).values({
    id: createId(),
    workspaceId: opts.workspaceId,
    jobId: opts.jobId,
    kind: `sms:${opts.kind}`,
    toEmail: to,
    subject: opts.body.slice(0, 120),
  });

  return { sent: true };
}
