import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { userMfa, workspaces } from "../../../../db/schema";
import { getNeonSessionUser } from "../../../../lib/auth";
import { decryptAppSecret } from "../../../../lib/crypto";
import {
  consumeRecoveryCode,
  recordSecurityEvent,
  setMfaVerifiedCookie,
  verifyTotpCode,
} from "../../../../lib/mfa";
import { getAppContext } from "../../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../../lib/security";

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const { db, env, kv } = await getAppContext(context);
  const user = await getNeonSessionUser(context, env);

  if (!user) {
    return context.redirect("/login");
  }

  const rate = await checkEdgeRateLimit(
    kv,
    `auth:mfa:${user.id}:${ip}`,
    8,
    15 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect("/login/mfa?error=rate_limited");
  }

  const mfaRow = await db.query.userMfa.findFirst({
    where: eq(userMfa.userId, user.id),
  });
  if (!mfaRow || !mfaRow.enabledAt) {
    return context.redirect("/app");
  }

  const workspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.ownerUserId, user.id),
    columns: { id: true },
  });

  const form = await context.request.formData();
  const code = String(form.get("code") ?? "").trim();
  const secret = await decryptAppSecret(mfaRow.totpSecretEnc, env, "mfa-totp");
  if (!secret) {
    console.error("Could not decrypt MFA TOTP secret for user", user.id);
    return context.redirect("/login/mfa?error=mfa_invalid_code");
  }

  // 1. Try 6-digit TOTP authenticator code
  const totp = await verifyTotpCode({
    secret,
    code,
    lastUsedStep: mfaRow.lastUsedStep,
  });

  if (totp.valid) {
    await db
      .update(userMfa)
      .set({ lastUsedStep: totp.step, updatedAt: new Date() })
      .where(eq(userMfa.userId, user.id));

    await setMfaVerifiedCookie(context, env, {
      userId: user.id,
      mfaVersion: mfaRow.mfaVersion,
    });
    await recordSecurityEvent(db, {
      workspaceId: workspace?.id ?? null,
      userId: user.id,
      type: "mfa_verified",
      request: context.request,
    });
    return context.redirect("/app");
  }

  // 2. Try single-use recovery code
  const recovery = await consumeRecoveryCode(code, mfaRow.recoveryCodeHashes);
  if (recovery.matched) {
    await db
      .update(userMfa)
      .set({
        recoveryCodeHashes: recovery.remainingHashes,
        updatedAt: new Date(),
      })
      .where(eq(userMfa.userId, user.id));

    await setMfaVerifiedCookie(context, env, {
      userId: user.id,
      mfaVersion: mfaRow.mfaVersion,
    });
    await recordSecurityEvent(db, {
      workspaceId: workspace?.id ?? null,
      userId: user.id,
      type: "mfa_recovery_used",
      request: context.request,
      metadata: { remainingCodes: recovery.remainingHashes.length },
    });
    return context.redirect("/app");
  }

  await recordSecurityEvent(db, {
    workspaceId: workspace?.id ?? null,
    userId: user.id,
    type: "mfa_failed",
    request: context.request,
  });
  return context.redirect("/login/mfa?error=mfa_invalid_code");
};
