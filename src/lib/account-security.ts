import type { NeonAuthServer } from "@neon/auth/server";
import type { APIContext, AstroGlobal } from "astro";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db";
import { securityEvents, workspaces, type SecurityEventType } from "../db/schema";
import { clearAuthSessionCookies, withNeonAuthContext } from "./auth";
import { resolveBrand, wrapBrandedEmailHtml } from "./brand";
import { sendEmail } from "./email";
import { isDemoUserEmail, type AppEnv } from "./env";
import {
  clearMfaVerifiedCookie,
  isMfaSatisfiedForUser,
  recordSecurityEvent,
  setMfaVerifiedCookie,
  type SecurityAlertWorkspace,
} from "./mfa";
import type { ErrorCode } from "./notices";
import { escapeHtml, getClientIp, sha256Hex } from "./security";
import { resolveStudioName } from "./studio";
import { formatStudioDateTime, sanitizeUserAgent } from "./tracking";

type AstroLike = Pick<APIContext, "request" | "cookies" | "url"> | AstroGlobal;

type AuthError = { status?: number; code?: string; message?: string };
type AuthResult<T> = { data?: T | null; error?: AuthError | null };

type NeonSession = {
  id?: string;
  token?: string;
  createdAt?: string | Date;
  expiresAt?: string | Date;
};
type NeonSessionData = {
  session?: NeonSession | null;
  user?: { id?: string; email?: string } | null;
};

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export function parseAccountEmail(raw: unknown): string | null {
  const parsed = emailSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function validateNewPassword(password: string, confirmation: string): ErrorCode | null {
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    return "password_invalid_length";
  }
  return password === confirmation ? null : "password_mismatch";
}

/** Rate-limit key that keeps raw email addresses out of KV. */
export async function emailRateLimitKey(scope: string, email: string): Promise<string> {
  return `${scope}:email:${(await sha256Hex(email)).slice(0, 32)}`;
}

function isUnavailable(error: AuthError): boolean {
  return !error.status || error.status >= 500;
}

function isRateLimited(error: AuthError): boolean {
  return error.status === 429;
}

function logAuthError(action: string, error: AuthError): void {
  console.error(`Neon Auth ${action} failed`, { status: error.status, code: error.code });
}

async function readSession(auth: NeonAuthServer): Promise<NeonSessionData | null> {
  const result = (await auth.getSession()) as AuthResult<NeonSessionData>;
  return result.error ? null : (result.data ?? null);
}

/** Best-effort lookup of the current session id, used to attach device details. */
export async function readSessionId(auth: NeonAuthServer): Promise<string | null> {
  try {
    return (await readSession(auth))?.session?.id ?? null;
  } catch {
    return null;
  }
}

// --- Active sessions ---

export type ActiveSession = {
  id: string;
  current: boolean;
  createdAt: Date;
  expiresAt: Date;
  /** False when no sign-in through this app was recorded for the session. */
  recognized: boolean;
  device: string;
  ip: string | null;
};

export type ActiveSessionList =
  | { status: "ok"; sessions: ActiveSession[] }
  | { status: "stale" | "unavailable" };

type SessionRecord = { id: string; token: string; createdAt: Date; expiresAt: Date };

async function fetchSessions(
  auth: NeonAuthServer,
): Promise<{ status: "ok"; records: SessionRecord[] } | { status: "stale" | "unavailable" }> {
  const result = (await auth.listSessions()) as AuthResult<NeonSession[]>;
  if (result.error) {
    // Better Auth refuses to list sessions once the current one is no longer fresh.
    if (result.error.status === 403) return { status: "stale" };
    logAuthError("list sessions", result.error);
    return { status: "unavailable" };
  }
  if (!Array.isArray(result.data)) return { status: "unavailable" };

  const records: SessionRecord[] = [];
  for (const s of result.data) {
    const createdAt = new Date(s.createdAt ?? NaN);
    const expiresAt = new Date(s.expiresAt ?? NaN);
    if (!s.id || !s.token || Number.isNaN(createdAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
      continue;
    }
    records.push({ id: s.id, token: s.token, createdAt, expiresAt });
  }
  return { status: "ok", records };
}

export function describeUserAgent(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  if (!ua) return "Unknown device";
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : null;
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "ChromeOS"
            : /Mac OS X|Macintosh/.test(ua)
              ? "macOS"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}

const SESSION_ORIGIN_EVENTS: SecurityEventType[] = [
  "sign_in_success",
  "account_created",
  "password_changed",
];

export function toActiveSessions(
  records: readonly Omit<SessionRecord, "token">[],
  currentId: string | null,
  events: readonly { ip: string | null; userAgent: string | null; metadata: Record<string, unknown> | null }[],
  currentDevice: { ip: string; userAgent: string | null },
): ActiveSession[] {
  const bySession = new Map<string, (typeof events)[number]>();
  for (const event of events) {
    const id = event.metadata?.sessionId;
    if (typeof id === "string" && !bySession.has(id)) bySession.set(id, event);
  }
  return records
    .map((record) => {
      const current = record.id === currentId;
      const origin = bySession.get(record.id) ?? (current ? currentDevice : null);
      return {
        id: record.id,
        current,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        recognized: Boolean(origin),
        device: origin ? describeUserAgent(origin.userAgent) : "Unrecognized session",
        ip: origin?.ip && origin.ip !== "unknown" ? origin.ip : null,
      };
    })
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) || b.createdAt.getTime() - a.createdAt.getTime(),
    );
}

/**
 * List the user's sessions for display. Session tokens never leave this module.
 * Neon only sees the server's own request, so device details come from our audit log.
 */
export async function listActiveSessions(
  astro: AstroLike,
  db: Db,
  env: AppEnv,
  userId: string,
): Promise<ActiveSessionList> {
  try {
    const loaded = await withNeonAuthContext(astro, env, async (auth) => {
      const [list, currentId] = await Promise.all([fetchSessions(auth), readSessionId(auth)]);
      return { list, currentId };
    });
    if (loaded.list.status !== "ok") return { status: loaded.list.status };
    if (!loaded.currentId) return { status: "unavailable" };

    const ids = loaded.list.records.map((r) => r.id);
    const events =
      ids.length === 0
        ? []
        : await db.query.securityEvents.findMany({
            where: and(
              eq(securityEvents.userId, userId),
              inArray(securityEvents.type, SESSION_ORIGIN_EVENTS),
              inArray(sql<string>`${securityEvents.metadata}->>'sessionId'`, ids),
            ),
            columns: { ip: true, userAgent: true, metadata: true },
            orderBy: [desc(securityEvents.createdAt)],
          });

    return {
      status: "ok",
      sessions: toActiveSessions(loaded.list.records, loaded.currentId, events, {
        ip: getClientIp(astro.request),
        userAgent: sanitizeUserAgent(astro.request),
      }),
    };
  } catch (err) {
    console.error("Failed to list active sessions", err);
    return { status: "unavailable" };
  }
}

function revokeError(error: AuthError): ErrorCode {
  if (isRateLimited(error)) return "rate_limited";
  logAuthError("revoke session", error);
  return "session_revoke_failed";
}

export async function revokeOtherSessions(
  astro: AstroLike,
  db: Db,
  env: AppEnv,
  actor: { userId: string; workspaceId: string },
): Promise<ErrorCode | null> {
  try {
    const result = (await withNeonAuthContext(astro, env, (auth) =>
      auth.revokeOtherSessions(),
    )) as AuthResult<{ status?: boolean }>;
    if (result.error) return revokeError(result.error);
  } catch (err) {
    console.error("Failed to revoke other sessions", err);
    return "session_revoke_failed";
  }
  await recordSecurityEvent(db, { ...actor, type: "other_sessions_revoked", request: astro.request });
  return null;
}

export async function revokeSessionById(
  astro: AstroLike,
  db: Db,
  env: AppEnv,
  actor: { userId: string; workspaceId: string },
  sessionId: string,
): Promise<ErrorCode | null> {
  try {
    const error = await withNeonAuthContext(astro, env, async (auth): Promise<ErrorCode | null> => {
      const [list, currentId] = await Promise.all([fetchSessions(auth), readSessionId(auth)]);
      if (list.status === "stale") return "sessions_reauth_required";
      if (list.status !== "ok" || !currentId) return "session_revoke_failed";
      const target = list.records.find((r) => r.id === sessionId);
      if (!target || target.id === currentId) return "session_not_found";
      const result = (await auth.revokeSession({ token: target.token })) as AuthResult<{
        status?: boolean;
      }>;
      if (result.error) return revokeError(result.error);
      return result.data?.status === false ? "session_revoke_failed" : null;
    });
    if (error) return error;
  } catch (err) {
    console.error("Failed to revoke session", err);
    return "session_revoke_failed";
  }
  await recordSecurityEvent(db, { ...actor, type: "session_revoked", request: astro.request });
  return null;
}

// --- Password change ---

export async function sendPasswordChangedEmail(
  db: Db,
  env: AppEnv,
  opts: {
    userEmail: string;
    workspace: SecurityAlertWorkspace;
    request: Request;
    viaReset: boolean;
  },
): Promise<void> {
  if (!env.RESEND_API_KEY) return;
  try {
    const studioName = resolveStudioName(opts.workspace);
    const brand = resolveBrand(opts.workspace);
    const when = formatStudioDateTime(new Date(), opts.workspace.timezone);
    const resetUrl = new URL("/login/forgot-password", env.APP_URL).toString();
    const action = opts.viaReset ? "reset" : "changed";
    const bodyHtml = `
      <p style="margin:0 0 12px;">The password for your <strong>${escapeHtml(studioName)}</strong> account was ${action}.</p>
      <div style="margin:16px 0;padding:14px 16px;background:#ffffff;border:1px solid #e7e5e4;border-radius:10px;font-size:14px;">
        <p style="margin:0 0 6px;"><strong>Time:</strong> ${escapeHtml(when)} (${escapeHtml(opts.workspace.timezone)})</p>
        <p style="margin:0 0 6px;"><strong>IP address:</strong> <code>${escapeHtml(getClientIp(opts.request))}</code></p>
        <p style="margin:0;"><strong>Browser:</strong> ${escapeHtml(sanitizeUserAgent(opts.request) || "Unknown")}</p>
      </div>
      <p style="margin:0 0 12px;font-size:14px;color:#57534e;">If this was you, no action is needed. If you didn't do this, <a href="${escapeHtml(resetUrl)}" style="color:${brand.accentColor};">reset your password</a> immediately and secure your email account.</p>
    `;
    await sendEmail(db, env, {
      workspaceId: opts.workspace.id,
      kind: opts.viaReset ? "security_password_reset" : "security_password_changed",
      to: opts.userEmail,
      subject: `Your ${studioName} password was ${action}`,
      html: wrapBrandedEmailHtml({ brand, studioName, studioInfo: opts.workspace, bodyHtml }),
    });
  } catch (err) {
    console.error("Failed to send password change email", err);
  }
}

type ChangePasswordResult =
  | { ok: true; signedIn: boolean }
  | { ok: false; error: ErrorCode | "signed_out" };

/**
 * Change the password and sign out every other session. Better Auth replaces the
 * current session as well, so an already verified 2FA cookie is rebound to the new one.
 */
export async function changeAccountPassword(
  astro: AstroLike,
  db: Db,
  env: AppEnv,
  opts: {
    user: { id: string; email: string };
    workspace: SecurityAlertWorkspace;
    currentPassword: string;
    newPassword: string;
  },
): Promise<ChangePasswordResult> {
  const actor = { userId: opts.user.id, workspaceId: opts.workspace.id };
  if (!opts.currentPassword || opts.currentPassword.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, error: "password_current_incorrect" };
  }
  if (opts.currentPassword === opts.newPassword) return { ok: false, error: "password_unchanged" };

  const mfa = await isMfaSatisfiedForUser(astro, db, env, opts.user.id);
  if (!mfa.verified) return { ok: false, error: "signed_out" };

  let outcome: { error: AuthError } | { error: null; sessionId: string | null; cookies: string };
  try {
    outcome = await withNeonAuthContext(astro, env, async (auth, jar) => {
      const result = (await auth.changePassword({
        currentPassword: opts.currentPassword,
        newPassword: opts.newPassword,
        revokeOtherSessions: true,
      })) as AuthResult<{ token?: string | null }>;
      if (result.error) return { error: result.error };

      const next = await readSession(auth).catch(() => null);
      const sessionId =
        next?.user?.id === opts.user.id && next.session?.id ? next.session.id : null;
      return { error: null, sessionId, cookies: jar.getBrowserCookies() };
    });
  } catch (err) {
    console.error("Failed to change password", err);
    return { ok: false, error: "password_change_failed" };
  }

  if (outcome.error) {
    const { error } = outcome;
    if (isRateLimited(error)) return { ok: false, error: "rate_limited" };
    if (error.code === "weak_password") return { ok: false, error: "password_invalid_length" };
    if (error.code === "identity_not_found") return { ok: false, error: "password_not_set" };
    // The SDK reports both a wrong password and a missing session as invalid_credentials.
    if (error.code === "invalid_credentials" && !/^unauthori[sz]ed$/i.test(error.message ?? "")) {
      await recordSecurityEvent(db, {
        ...actor,
        type: "password_change_failed",
        request: astro.request,
      });
      return { ok: false, error: "password_current_incorrect" };
    }
    if (error.status === 401) return { ok: false, error: "signed_out" };
    logAuthError("change password", error);
    return { ok: false, error: "password_change_failed" };
  }

  if (mfa.enabled) {
    if (outcome.sessionId) {
      await setMfaVerifiedCookie(astro, env, {
        userId: opts.user.id,
        mfaVersion: mfa.mfaVersion,
        cookieHeader: outcome.cookies,
      });
    } else {
      clearMfaVerifiedCookie(astro);
    }
  }

  await recordSecurityEvent(db, {
    ...actor,
    type: "password_changed",
    request: astro.request,
    metadata: outcome.sessionId ? { sessionId: outcome.sessionId } : undefined,
  });
  await sendPasswordChangedEmail(db, env, {
    userEmail: opts.user.email,
    workspace: opts.workspace,
    request: astro.request,
    viaReset: false,
  });
  return { ok: true, signedIn: Boolean(outcome.sessionId) };
}

// --- Password reset ---

const RESET_EMAIL_COOKIE = "simple_crm_reset_email";

export function rememberResetEmail(astro: AstroLike, email: string): void {
  astro.cookies.set(RESET_EMAIL_COOKIE, email, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: astro.url.protocol === "https:",
    maxAge: 30 * 60,
  });
}

export function readResetEmail(astro: AstroLike): string | null {
  return parseAccountEmail(astro.cookies.get(RESET_EMAIL_COOKIE)?.value);
}

export function forgetResetEmail(astro: AstroLike): void {
  astro.cookies.delete(RESET_EMAIL_COOKIE, { path: "/" });
}

/** Ask Neon Auth to email a reset code. Unknown addresses look identical to known ones. */
export async function requestPasswordResetCode(
  astro: AstroLike,
  env: AppEnv,
  email: string,
): Promise<ErrorCode | null> {
  if (isDemoUserEmail(email, env)) return "account_demo_blocked";
  try {
    const result = (await withNeonAuthContext(
      astro,
      env,
      (auth) => auth.emailOtp.sendVerificationOtp({ email, type: "forget-password" }),
      { isolated: true },
    )) as AuthResult<unknown>;
    if (!result.error) return null;
    if (isRateLimited(result.error)) return "rate_limited";
    logAuthError("send reset code", result.error);
    return isUnavailable(result.error) ? "reset_unavailable" : null;
  } catch (err) {
    console.error("Failed to request password reset code", err);
    return "reset_unavailable";
  }
}

/**
 * The reset endpoint returns no user. Sign in once on the server, in a cookie jar the
 * browser never sees, to identify the account and end all of its sessions even when
 * Neon's "Revoke sessions on password reset" setting is off.
 */
async function endSessionsAfterReset(
  astro: AstroLike,
  env: AppEnv,
  email: string,
  password: string,
): Promise<{ userId: string; email: string; revoked: boolean } | null> {
  return withNeonAuthContext(
    astro,
    env,
    async (auth) => {
      const signIn = (await auth.signIn.email({ email, password })) as AuthResult<{
        user?: { id?: string; email?: string } | null;
      }>;
      const user = signIn.data?.user;
      if (signIn.error || !user?.id) {
        logAuthError("post-reset sign-in", signIn.error ?? {});
        return null;
      }
      let revoked = false;
      try {
        const result = (await auth.revokeSessions()) as AuthResult<unknown>;
        revoked = !result.error;
        if (result.error) logAuthError("post-reset revoke", result.error);
      } finally {
        if (!revoked) await Promise.resolve(auth.signOut()).catch(() => {});
      }
      return { userId: user.id, email: user.email || email, revoked };
    },
    { isolated: true },
  ).catch((err) => {
    console.error("Failed to end sessions after password reset", err);
    return null;
  });
}

export async function resetPasswordWithCode(
  astro: AstroLike,
  db: Db,
  env: AppEnv,
  opts: { email: string; code: string; newPassword: string },
): Promise<ErrorCode | null> {
  const { email, newPassword } = opts;
  if (isDemoUserEmail(email, env)) return "account_demo_blocked";
  const otp = opts.code.replace(/[\s-]+/g, "");
  if (!/^[A-Za-z0-9]{4,12}$/.test(otp)) return "reset_code_invalid";

  try {
    const result = (await withNeonAuthContext(
      astro,
      env,
      (auth) => auth.emailOtp.resetPassword({ email, otp, password: newPassword }),
      { isolated: true },
    )) as AuthResult<unknown>;
    if (result.error) {
      if (isRateLimited(result.error)) return "rate_limited";
      if (result.error.code === "weak_password") return "password_invalid_length";
      if (result.error.status === 403) return "reset_code_locked";
      if (isUnavailable(result.error)) {
        logAuthError("reset password", result.error);
        return "reset_unavailable";
      }
      return "reset_code_invalid";
    }
  } catch (err) {
    console.error("Failed to reset password", err);
    return "reset_unavailable";
  }

  // The password has changed; nothing below may turn this into an error response.
  forgetResetEmail(astro);
  clearAuthSessionCookies(astro);
  clearMfaVerifiedCookie(astro);

  const account = await endSessionsAfterReset(astro, env, email, newPassword);
  if (!account) return null;
  try {
    const workspace = await db.query.workspaces.findFirst({
      where: eq(workspaces.ownerUserId, account.userId),
    });
    await recordSecurityEvent(db, {
      workspaceId: workspace?.id ?? null,
      userId: account.userId,
      type: "password_reset",
      request: astro.request,
      metadata: { sessionsRevoked: account.revoked },
    });
    if (workspace) {
      await sendPasswordChangedEmail(db, env, {
        userEmail: account.email,
        workspace,
        request: astro.request,
        viaReset: true,
      });
    }
  } catch (err) {
    console.error("Failed to record password reset", err);
  }
  return null;
}
