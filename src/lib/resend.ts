import { timingSafeEqual } from "./security";

const WEBHOOK_MAX_AGE_SECONDS = 300;

export type ResendWebhookEventType =
  | "email.sent"
  | "email.delivered"
  | "email.delivery_delayed"
  | "email.complained"
  | "email.bounced"
  | "email.opened"
  | "email.clicked";

export type ResendWebhookPayload = {
  type?: string;
  created_at?: string;
  data?: {
    email_id?: string;
    from?: string;
    to?: string[];
    subject?: string;
    created_at?: string;
    click?: {
      ipAddress?: string;
      link?: string;
      timestamp?: string;
      userAgent?: string;
    };
    open?: {
      ipAddress?: string;
      timestamp?: string;
      userAgent?: string;
    };
  };
};

function decodeWebhookSecret(secret: string): Uint8Array | null {
  const trimmed = secret.trim();
  if (!trimmed) return null;
  const rawBase64 = trimmed.startsWith("whsec_")
    ? trimmed.slice("whsec_".length)
    : trimmed;
  try {
    const binary = atob(rawBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

async function hmacSha256Base64(
  keyBytes: Uint8Array,
  message: string,
): Promise<string> {
  const keyBuffer = keyBytes.buffer.slice(
    keyBytes.byteOffset,
    keyBytes.byteOffset + keyBytes.byteLength,
  ) as ArrayBuffer;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(message),
  );
  const bytes = new Uint8Array(sig);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Verify a Resend (Svix) webhook request using Web Crypto HMAC-SHA256.
 * Rejects stale timestamps (> 5 minutes) and compares every v1 signature
 * in constant time.
 */
export async function verifyResendWebhook(opts: {
  rawBody: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
  secret: string;
}): Promise<boolean> {
  const { rawBody, svixId, svixTimestamp, svixSignature, secret } = opts;
  if (!svixId || !svixTimestamp || !svixSignature) return false;
  if (!/^\d+$/.test(svixTimestamp)) return false;

  const timestampSeconds = Number(svixTimestamp);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !Number.isFinite(timestampSeconds) ||
    Math.abs(nowSeconds - timestampSeconds) > WEBHOOK_MAX_AGE_SECONDS
  ) {
    return false;
  }

  const keyBytes = decodeWebhookSecret(secret);
  if (!keyBytes) return false;

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expected = await hmacSha256Base64(keyBytes, signedContent);

  const signatures = svixSignature.trim().split(/\s+/);
  for (const entry of signatures) {
    const commaIdx = entry.indexOf(",");
    if (commaIdx <= 0) continue;
    const version = entry.slice(0, commaIdx);
    const sig = entry.slice(commaIdx + 1);
    if (version !== "v1" || !sig) continue;
    if (await timingSafeEqual(expected, sig)) {
      return true;
    }
  }

  return false;
}

export function parseResendEventDate(raw?: string | null): Date {
  if (!raw) return new Date();
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}
