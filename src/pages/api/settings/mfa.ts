import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { userMfa } from "../../../db/schema";
import { decryptAppSecret, encryptAppSecret } from "../../../lib/crypto";
import { isDemoUserEmail } from "../../../lib/env";
import {
  clearMfaVerifiedCookie,
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  recordSecurityEvent,
  setMfaVerifiedCookie,
  verifyTotpCode,
} from "../../../lib/mfa";
import { requirePhotographer } from "../../../lib/request";

export const RECOVERY_FLASH_COOKIE = "simple_crm_mfa_codes";

function setRecoveryFlashCookie(
  context: Parameters<APIRoute>[0],
  encryptedCodes: string,
): void {
  context.cookies.set(RECOVERY_FLASH_COOKIE, encryptedCodes, {
    path: "/app/settings/security",
    httpOnly: true,
    sameSite: "lax",
    secure: context.url.protocol === "https:",
    maxAge: 120,
  });
}

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  if (isDemoUserEmail(user.email, env)) {
    return context.redirect("/app/settings/security?error=mfa_demo_blocked");
  }

  const form = await context.request.formData();
  const action = String(form.get("action") ?? "").trim();
  const existing = await db.query.userMfa.findFirst({
    where: eq(userMfa.userId, user.id),
  });
  const now = new Date();

  if (action === "start") {
    if (existing?.enabledAt) {
      return context.redirect("/app/settings/security");
    }
    const secret = generateTotpSecret();
    const secretEnc = await encryptAppSecret(secret, env, "mfa-totp");
    if (existing) {
      await db
        .update(userMfa)
        .set({
          totpSecretEnc: secretEnc,
          enabledAt: null,
          lastUsedStep: null,
          recoveryCodeHashes: [],
          updatedAt: now,
        })
        .where(eq(userMfa.userId, user.id));
    } else {
      await db.insert(userMfa).values({
        userId: user.id,
        totpSecretEnc: secretEnc,
        enabledAt: null,
        mfaVersion: 1,
        recoveryCodeHashes: [],
      });
    }
    return context.redirect("/app/settings/security");
  }

  if (action === "cancel") {
    if (existing && !existing.enabledAt) {
      await db.delete(userMfa).where(eq(userMfa.userId, user.id));
    }
    return context.redirect("/app/settings/security?notice=mfa_setup_cancelled");
  }

  if (action === "confirm") {
    if (!existing || existing.enabledAt) {
      return context.redirect("/app/settings/security");
    }
    const code = String(form.get("code") ?? "").trim();
    const secret = await decryptAppSecret(existing.totpSecretEnc, env, "mfa-totp");
    if (!secret) {
      return context.redirect("/app/settings/security?error=mfa_invalid_code");
    }
    const check = await verifyTotpCode({ secret, code });
    if (!check.valid) {
      return context.redirect("/app/settings/security?error=mfa_invalid_code");
    }

    const { plaintextCodes, hashedCodes } = await generateRecoveryCodes(8);
    const nextVersion = existing.mfaVersion + 1;

    await db
      .update(userMfa)
      .set({
        enabledAt: now,
        lastUsedStep: check.step,
        mfaVersion: nextVersion,
        recoveryCodeHashes: hashedCodes,
        updatedAt: now,
      })
      .where(eq(userMfa.userId, user.id));

    await setMfaVerifiedCookie(context, env, {
      userId: user.id,
      mfaVersion: nextVersion,
    });

    const flashEnc = await encryptAppSecret(
      JSON.stringify(plaintextCodes),
      env,
      "mfa-recovery-flash",
    );
    setRecoveryFlashCookie(context, flashEnc);

    await recordSecurityEvent(db, {
      workspaceId: workspace.id,
      userId: user.id,
      type: "mfa_enabled",
      request: context.request,
    });

    return context.redirect("/app/settings/security?notice=mfa_enabled");
  }

  if (action === "regenerate") {
    if (!existing?.enabledAt) {
      return context.redirect("/app/settings/security");
    }
    const code = String(form.get("code") ?? "").trim();
    const secret = await decryptAppSecret(existing.totpSecretEnc, env, "mfa-totp");
    const check = secret
      ? await verifyTotpCode({
          secret,
          code,
          lastUsedStep: existing.lastUsedStep,
        })
      : { valid: false as const };

    if (!check.valid) {
      return context.redirect("/app/settings/security?error=mfa_invalid_code");
    }

    const { plaintextCodes, hashedCodes } = await generateRecoveryCodes(8);
    await db
      .update(userMfa)
      .set({
        lastUsedStep: check.step,
        recoveryCodeHashes: hashedCodes,
        updatedAt: now,
      })
      .where(eq(userMfa.userId, user.id));

    const flashEnc = await encryptAppSecret(
      JSON.stringify(plaintextCodes),
      env,
      "mfa-recovery-flash",
    );
    setRecoveryFlashCookie(context, flashEnc);

    await recordSecurityEvent(db, {
      workspaceId: workspace.id,
      userId: user.id,
      type: "mfa_recovery_regenerated",
      request: context.request,
    });

    return context.redirect("/app/settings/security?notice=mfa_recovery_regenerated");
  }

  if (action === "disable") {
    if (!existing?.enabledAt) {
      return context.redirect("/app/settings/security");
    }
    const code = String(form.get("code") ?? "").trim();
    const secret = await decryptAppSecret(existing.totpSecretEnc, env, "mfa-totp");
    const totp = secret
      ? await verifyTotpCode({
          secret,
          code,
          lastUsedStep: existing.lastUsedStep,
        })
      : { valid: false as const };

    let authorized = totp.valid;
    if (!authorized) {
      const recovery = await consumeRecoveryCode(code, existing.recoveryCodeHashes);
      authorized = recovery.matched;
    }

    if (!authorized) {
      return context.redirect("/app/settings/security?error=mfa_invalid_code");
    }

    await db.delete(userMfa).where(eq(userMfa.userId, user.id));
    clearMfaVerifiedCookie(context);

    await recordSecurityEvent(db, {
      workspaceId: workspace.id,
      userId: user.id,
      type: "mfa_disabled",
      request: context.request,
    });

    return context.redirect("/app/settings/security?notice=mfa_disabled");
  }

  return context.redirect("/app/settings/security");
};
