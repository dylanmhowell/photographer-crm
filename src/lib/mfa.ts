import { and, desc, eq, gte } from "drizzle-orm";
import type { APIContext, AstroGlobal } from "astro";
import type { Db } from "../db";
import { securityEvents, userMfa, type SecurityEventType } from "../db/schema";
import { resolveBrand, wrapBrandedEmailHtml } from "./brand";
import { sendEmail } from "./email";
import type { AppEnv } from "./env";
import { createId } from "./id";
import { escapeHtml, getClientIp, sha256Hex, timingSafeEqual } from "./security";
import { resolveStudioName } from "./studio";
import { formatStudioDateTime, sanitizeUserAgent } from "./tracking";

type AstroLike = Pick<APIContext, "request" | "cookies" | "url"> | AstroGlobal;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // unambiguous chars
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const MFA_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 14; // 14 days (still bound to current Neon session cookie)

export function mfaCookieName(url: URL): string {
  return url.protocol === "https:" ? "__Host-crm_mfa" : "crm_mfa";
}

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

export function base32Decode(input: string): Uint8Array | null {
  const cleaned = input.toUpperCase().replace(/[\s=-]+/g, "");
  if (!cleaned) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** Generate a 160-bit cryptographically random TOTP secret encoded as Base32. */
export function generateTotpSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return base32Encode(bytes);
}

export function formatTotpSecretForDisplay(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

/**
 * Percent-encode an otpauth label part, truncating on a character boundary so the
 * encoded result fits `maxEncodedLength`. Colons separate issuer from account in
 * the Key URI Format, so they are not allowed inside either part.
 */
function encodeOtpAuthLabelPart(raw: string, fallback: string, maxEncodedLength: number): string {
  const cleaned = raw.toWellFormed().replace(/[:\s]+/g, " ").trim() || fallback;
  let kept = "";
  for (const ch of cleaned) {
    if (encodeURIComponent(kept + ch).length > maxEncodedLength) break;
    kept += ch;
  }
  return encodeURIComponent(kept.trim());
}

export function buildOtpAuthUri(opts: {
  issuer: string;
  accountName: string;
  secret: string;
}): string {
  // These limits keep the URI under 400 bytes, within the QR encoder's capacity.
  const issuer = encodeOtpAuthLabelPart(opts.issuer, "Simple CRM", 90);
  const account = encodeOtpAuthLabelPart(opts.accountName, "studio", 120);
  // encodeURIComponent (unlike URLSearchParams) encodes spaces as %20, as the Key URI Format expects.
  return (
    `otpauth://totp/${issuer}:${account}?secret=${encodeURIComponent(opts.secret)}` +
    `&issuer=${issuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`
  );
}

export async function generateTotpCodeForStep(
  secretBase32: string,
  step: number,
): Promise<string | null> {
  const keyBytes = base32Decode(secretBase32);
  if (!keyBytes || keyBytes.length === 0) return null;

  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  const high = Math.floor(step / 0x100000000);
  const low = step >>> 0;
  view.setUint32(0, high, false);
  view.setUint32(4, low, false);

  const keyCopy = keyBytes.buffer.slice(
    keyBytes.byteOffset,
    keyBytes.byteOffset + keyBytes.byteLength,
  ) as ArrayBuffer;

  const hmacKey = await crypto.subtle.importKey(
    "raw",
    keyCopy,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, counterBuf));
  const offset = sig[sig.length - 1]! & 0x0f;
  const binary =
    ((sig[offset]! & 0x7f) << 24) |
    ((sig[offset + 1]! & 0xff) << 16) |
    ((sig[offset + 2]! & 0xff) << 8) |
    (sig[offset + 3]! & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, "0");
}

/**
 * Verify a 6-digit TOTP code with ±1 window clock skew and strict replay rejection
 * against `lastUsedStep`.
 */
export async function verifyTotpCode(opts: {
  secret: string;
  code: string;
  nowMs?: number;
  lastUsedStep?: number | null;
}): Promise<{ valid: true; step: number } | { valid: false }> {
  const normalized = opts.code.replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(normalized)) return { valid: false };

  const currentStep = Math.floor((opts.nowMs ?? Date.now()) / 1000 / TOTP_STEP_SECONDS);
  for (const delta of [-1, 0, 1]) {
    const candidateStep = currentStep + delta;
    if (opts.lastUsedStep != null && candidateStep <= opts.lastUsedStep) {
      continue;
    }
    const expected = await generateTotpCodeForStep(opts.secret, candidateStep);
    if (expected && (await timingSafeEqual(expected, normalized))) {
      return { valid: true, step: candidateStep };
    }
  }
  return { valid: false };
}

function randomRecoveryCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let raw = "";
  for (let i = 0; i < 12; i++) {
    raw += RECOVERY_ALPHABET[bytes[i]! % RECOVERY_ALPHABET.length]!;
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export async function generateRecoveryCodes(count = 8): Promise<{
  plaintextCodes: string[];
  hashedCodes: string[];
}> {
  const plaintextCodes: string[] = [];
  const hashedCodes: string[] = [];
  for (let i = 0; i < count; i++) {
    const code = randomRecoveryCode();
    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    const saltHex = [...saltBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const normalized = code.replace(/[^A-Z0-9]/g, "");
    const hash = await sha256Hex(`${saltHex}:${normalized}`);
    plaintextCodes.push(code);
    hashedCodes.push(`${saltHex}:${hash}`);
  }
  return { plaintextCodes, hashedCodes };
}

export async function consumeRecoveryCode(
  rawInput: string,
  storedHashes: readonly string[],
): Promise<{ matched: boolean; remainingHashes: string[] }> {
  const normalized = rawInput.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (normalized.length < 8) {
    return { matched: false, remainingHashes: [...storedHashes] };
  }

  let matchedIndex = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    const entry = storedHashes[i] ?? "";
    const colon = entry.indexOf(":");
    if (colon <= 0) continue;
    const saltHex = entry.slice(0, colon);
    const expectedHash = entry.slice(colon + 1);
    const actualHash = await sha256Hex(`${saltHex}:${normalized}`);
    if (await timingSafeEqual(expectedHash, actualHash)) {
      matchedIndex = i;
    }
  }

  if (matchedIndex === -1) {
    return { matched: false, remainingHashes: [...storedHashes] };
  }

  const remainingHashes = storedHashes.filter((_, idx) => idx !== matchedIndex);
  return { matched: true, remainingHashes };
}

// --- Signed MFA session cookie bound to the active Neon Auth session cookie ---

export function extractAuthSessionBindingToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  const tokens: string[] = [];
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (
      /^(?:__Secure-|__Host-)?(?:neon[-_]?auth|better-auth)\.session_token$/i.test(name) &&
      val
    ) {
      tokens.push(`${name}=${val}`);
    }
  }
  if (tokens.length > 0) return tokens.sort().join("|");

  // Fallback for alternate Neon/Better Auth session cookie names
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (/^(?:__Secure-|__Host-)?(?:neon[-_]?auth|better-auth)/i.test(name) && val) {
      tokens.push(`${name}=${val}`);
    }
  }
  return tokens.length > 0 ? tokens.sort().join("|") : null;
}

async function signMfaPayload(payload: string, cookieSecret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`simple-crm:mfa-cookie:v1:${cookieSecret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createMfaCookieValue(opts: {
  userId: string;
  mfaVersion: number;
  sessionBindingToken: string;
  cookieSecret: string;
  nowMs?: number;
}): Promise<string> {
  const bindingHash = (await sha256Hex(opts.sessionBindingToken)).slice(0, 32);
  const expSec = Math.floor((opts.nowMs ?? Date.now()) / 1000) + MFA_COOKIE_MAX_AGE_SECONDS;
  const payload = `v1.${opts.userId}.${opts.mfaVersion}.${bindingHash}.${expSec}`;
  const sig = await signMfaPayload(payload, opts.cookieSecret);
  return `${payload}.${sig}`;
}

export async function verifyMfaCookieValue(opts: {
  cookieValue: string | undefined;
  expectedUserId: string;
  expectedMfaVersion: number;
  sessionBindingToken: string | null;
  cookieSecret: string;
  nowMs?: number;
}): Promise<boolean> {
  if (!opts.cookieValue || !opts.sessionBindingToken) return false;
  const parts = opts.cookieValue.split(".");
  if (parts.length !== 6 || parts[0] !== "v1") return false;
  const [, userId, versionStr, bindingHash, expStr, sig] = parts;
  if (!userId || !versionStr || !bindingHash || !expStr || !sig) return false;
  if (userId !== opts.expectedUserId) return false;
  if (Number(versionStr) !== opts.expectedMfaVersion) return false;

  const expSec = Number(expStr);
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (!Number.isFinite(expSec) || expSec <= nowSec) return false;

  const expectedBindingHash = (await sha256Hex(opts.sessionBindingToken)).slice(0, 32);
  if (!(await timingSafeEqual(expectedBindingHash, bindingHash))) return false;

  const payload = `v1.${userId}.${versionStr}.${bindingHash}.${expStr}`;
  const expectedSig = await signMfaPayload(payload, opts.cookieSecret);
  return timingSafeEqual(expectedSig, sig);
}

export async function setMfaVerifiedCookie(
  astro: AstroLike,
  env: Pick<AppEnv, "NEON_AUTH_COOKIE_SECRET">,
  opts: {
    userId: string;
    mfaVersion: number;
    /** Cookie header holding a session token issued during this request. */
    cookieHeader?: string;
  },
): Promise<void> {
  const binding = extractAuthSessionBindingToken(
    opts.cookieHeader ?? astro.request.headers.get("cookie"),
  );
  if (!binding) return;
  const value = await createMfaCookieValue({
    userId: opts.userId,
    mfaVersion: opts.mfaVersion,
    sessionBindingToken: binding,
    cookieSecret: env.NEON_AUTH_COOKIE_SECRET,
  });
  const isSecure = astro.url.protocol === "https:";
  astro.cookies.set(mfaCookieName(astro.url), value, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    maxAge: MFA_COOKIE_MAX_AGE_SECONDS,
  });
}

export function clearMfaVerifiedCookie(astro: AstroLike): void {
  astro.cookies.delete("__Host-crm_mfa", { path: "/" });
  astro.cookies.delete("crm_mfa", { path: "/" });
}

export async function isMfaSatisfiedForUser(
  astro: AstroLike,
  db: Db,
  env: Pick<AppEnv, "NEON_AUTH_COOKIE_SECRET">,
  userId: string,
): Promise<{ enabled: boolean; verified: boolean; mfaVersion: number }> {
  const row = await db.query.userMfa.findFirst({
    where: eq(userMfa.userId, userId),
    columns: { enabledAt: true, mfaVersion: true },
  });
  if (!row || !row.enabledAt) {
    return { enabled: false, verified: true, mfaVersion: 0 };
  }

  const cookieVal = astro.cookies.get(mfaCookieName(astro.url))?.value;
  const binding = extractAuthSessionBindingToken(astro.request.headers.get("cookie"));
  const verified = await verifyMfaCookieValue({
    cookieValue: cookieVal,
    expectedUserId: userId,
    expectedMfaVersion: row.mfaVersion,
    sessionBindingToken: binding,
    cookieSecret: env.NEON_AUTH_COOKIE_SECRET,
  });
  return { enabled: true, verified, mfaVersion: row.mfaVersion };
}

// --- Security audit log & new-device login alerts ---

export async function recordSecurityEvent(
  db: Db,
  opts: {
    workspaceId?: string | null;
    userId?: string | null;
    type: SecurityEventType;
    request?: Request;
    ip?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const ip = opts.ip ?? (opts.request ? getClientIp(opts.request) : null);
    const userAgent =
      opts.userAgent ?? (opts.request ? sanitizeUserAgent(opts.request) : null);
    await db.insert(securityEvents).values({
      id: createId(),
      workspaceId: opts.workspaceId ?? null,
      userId: opts.userId ?? null,
      type: opts.type,
      ip: ip?.slice(0, 64) || null,
      userAgent: userAgent?.slice(0, 512) || null,
      metadata: opts.metadata ?? null,
    });
  } catch (err) {
    console.error("Failed to record security event", opts.type, err);
  }
}

export const SECURITY_EVENT_LABELS: Record<
  SecurityEventType,
  { label: string; tone: "neutral" | "success" | "warn" }
> = {
  sign_in_success: { label: "Signed in", tone: "success" },
  sign_in_failed: { label: "Failed sign-in attempt", tone: "warn" },
  account_created: { label: "Account created", tone: "success" },
  password_changed: { label: "Password changed", tone: "warn" },
  password_change_failed: { label: "Failed password change", tone: "warn" },
  password_reset: { label: "Password reset by email", tone: "warn" },
  session_revoked: { label: "Signed out another device", tone: "neutral" },
  other_sessions_revoked: { label: "Signed out all other devices", tone: "neutral" },
  mfa_verified: { label: "2FA verified", tone: "success" },
  mfa_failed: { label: "Failed 2FA code", tone: "warn" },
  mfa_enabled: { label: "Two-factor authentication enabled", tone: "success" },
  mfa_disabled: { label: "Two-factor authentication disabled", tone: "warn" },
  mfa_recovery_used: { label: "2FA recovery code used", tone: "warn" },
  mfa_recovery_regenerated: { label: "2FA recovery codes regenerated", tone: "neutral" },
  token_rotated: { label: "Client portal link rotated", tone: "neutral" },
  google_connected: { label: "Google Calendar connected", tone: "success" },
  google_disconnected: { label: "Google Calendar disconnected", tone: "neutral" },
};

export type SecurityAlertWorkspace = {
  id: string;
  name: string;
  businessName: string | null;
  legalName: string | null;
  photographerName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  websiteUrl: string | null;
  studioAddress: string | null;
  instagramHandle: string | null;
  timezone: string;
  brandLogoUrl: string | null;
  brandAccentColor: string | null;
  brandBackgroundColor: string | null;
  brandHeadingFont: string | null;
  brandBodyFont: string | null;
};

/**
 * Send a security alert email when the studio owner signs in from an IP/browser
 * not seen in the last 30 days (when Resend is configured).
 */
export async function maybeSendNewDeviceSignInAlert(
  db: Db,
  env: AppEnv,
  opts: {
    userId: string;
    userEmail: string;
    workspace: SecurityAlertWorkspace;
    ip: string;
    userAgent: string | null;
  },
): Promise<void> {
  if (!env.RESEND_API_KEY) return;

  try {
    const cutoff = new Date(Date.now() - 30 * 86_400_000);
    const recent = await db.query.securityEvents.findMany({
      where: and(
        eq(securityEvents.userId, opts.userId),
        eq(securityEvents.type, "sign_in_success"),
        gte(securityEvents.createdAt, cutoff),
      ),
      orderBy: [desc(securityEvents.createdAt)],
      limit: 50,
    });

    // Skip alert on the very first recorded sign-in to avoid noisy onboarding emails,
    // or if this exact IP + User-Agent has already signed in recently.
    if (recent.length === 0) return;
    const seenBefore = recent.some(
      (ev) => ev.ip === opts.ip && (ev.userAgent ?? null) === opts.userAgent,
    );
    if (seenBefore) return;

    const studioName = resolveStudioName(opts.workspace);
    const brand = resolveBrand(opts.workspace);
    const when = formatStudioDateTime(new Date(), opts.workspace.timezone);
    const securityUrl = new URL("/app/settings/security", env.APP_URL).toString();

    const bodyHtml = `
      <p style="margin:0 0 12px;">A new sign-in to <strong>${escapeHtml(studioName)}</strong> was detected from an unrecognized IP address or browser.</p>
      <div style="margin:16px 0;padding:14px 16px;background:#ffffff;border:1px solid #e7e5e4;border-radius:10px;font-size:14px;">
        <p style="margin:0 0 6px;"><strong>Time:</strong> ${escapeHtml(when)} (${escapeHtml(opts.workspace.timezone)})</p>
        <p style="margin:0 0 6px;"><strong>IP address:</strong> <code>${escapeHtml(opts.ip)}</code></p>
        <p style="margin:0;"><strong>Browser:</strong> ${escapeHtml(opts.userAgent || "Unknown")}</p>
      </div>
      <p style="margin:0 0 12px;font-size:14px;color:#57534e;">If this was you, no action is needed. If you don't recognize this sign-in, change your password immediately and review your <a href="${escapeHtml(securityUrl)}" style="color:${brand.accentColor};">Security settings</a>.</p>
    `;

    await sendEmail(db, env, {
      workspaceId: opts.workspace.id,
      kind: "security_new_signin",
      to: opts.userEmail,
      subject: `New sign-in to ${studioName}`,
      html: wrapBrandedEmailHtml({
        brand,
        studioName,
        studioInfo: opts.workspace,
        bodyHtml,
      }),
    });
  } catch (err) {
    console.error("Failed to send new-device sign-in alert", err);
  }
}
