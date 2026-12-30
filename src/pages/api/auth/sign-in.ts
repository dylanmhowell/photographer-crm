import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { userMfa, workspaces } from "../../../db/schema";
import { readSessionId } from "../../../lib/account-security";
import { withNeonAuthContext } from "../../../lib/auth";
import { isDemoUserEmail } from "../../../lib/env";
import {
  clearMfaVerifiedCookie,
  maybeSendNewDeviceSignInAlert,
  recordSecurityEvent,
} from "../../../lib/mfa";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";
import { sanitizeUserAgent } from "../../../lib/tracking";
import { verifyTurnstileToken } from "../../../lib/turnstile";

const signInSchema = z.object({
  email: z.string().trim().max(254).pipe(z.email()),
  password: z.string().min(1).max(256),
});

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const { env, db, kv } = await getAppContext(context);

  const rate = await checkEdgeRateLimit(kv, `auth:signin:${ip}`, 10, 15 * 60_000);
  if (!rate.allowed) {
    return context.redirect("/login?error=rate_limited");
  }

  const form = await context.request.formData();

  const turnstile = await verifyTurnstileToken(
    env,
    String(form.get("cf-turnstile-response") ?? ""),
    ip,
  );
  if (!turnstile.ok) {
    return context.redirect("/login?error=turnstile_failed");
  }

  const parsed = signInSchema.safeParse({
    email: String(form.get("email") ?? ""),
    password: String(form.get("password") ?? ""),
  });
  if (!parsed.success) {
    return context.redirect("/login?error=invalid_credentials");
  }

  clearMfaVerifiedCookie(context);

  try {
    let signedInUser: { id: string; email: string } | null = null;
    let sessionId: string | null = null;
    await withNeonAuthContext(context, env, async (auth) => {
      const result = (await auth.signIn.email(parsed.data)) as {
        data?: { user?: { id?: string; email?: string } | null } | null;
        error?: { message?: string } | null;
      };
      if (result.error) {
        throw new Error("invalid_credentials");
      }
      if (result.data?.user?.id) {
        signedInUser = {
          id: result.data.user.id,
          email: result.data.user.email || parsed.data.email,
        };
      } else {
        const session = (await auth.getSession()) as {
          data?: { user?: { id?: string; email?: string } | null } | null;
        };
        if (session?.data?.user?.id) {
          signedInUser = {
            id: session.data.user.id,
            email: session.data.user.email || parsed.data.email,
          };
        }
      }
      sessionId = await readSessionId(auth);
    });

    if (signedInUser) {
      const userObj = signedInUser as { id: string; email: string };
      const [mfaRow, workspace] = await Promise.all([
        db.query.userMfa.findFirst({
          where: eq(userMfa.userId, userObj.id),
          columns: { enabledAt: true },
        }),
        db.query.workspaces.findFirst({
          where: eq(workspaces.ownerUserId, userObj.id),
        }),
      ]);

      const ua = sanitizeUserAgent(context.request);
      if (workspace && !isDemoUserEmail(userObj.email, env)) {
        await maybeSendNewDeviceSignInAlert(db, env, {
          userId: userObj.id,
          userEmail: userObj.email,
          workspace,
          ip,
          userAgent: ua,
        });
      }

      await recordSecurityEvent(db, {
        workspaceId: workspace?.id ?? null,
        userId: userObj.id,
        type: "sign_in_success",
        ip,
        userAgent: ua,
        metadata: sessionId ? { sessionId } : undefined,
      });

      if (mfaRow?.enabledAt) {
        return context.redirect("/login/mfa");
      }
    }

    return context.redirect("/app");
  } catch {
    await recordSecurityEvent(db, {
      type: "sign_in_failed",
      ip,
      userAgent: sanitizeUserAgent(context.request),
      metadata: { emailDomain: parsed.data.email.split("@")[1] ?? null },
    });
    return context.redirect("/login?error=invalid_credentials");
  }
};
