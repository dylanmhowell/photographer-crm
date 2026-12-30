import type { APIRoute } from "astro";
import { z } from "zod";
import { readSessionId } from "../../../lib/account-security";
import { withNeonAuthContext } from "../../../lib/auth";
import { recordSecurityEvent } from "../../../lib/mfa";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";
import { verifyTurnstileToken } from "../../../lib/turnstile";
import { ensureWorkspaceForUser, isSignupOpen } from "../../../lib/workspace";

const signUpSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(254).pipe(z.email()),
  password: z.string().min(8).max(128),
});

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const { env, db, kv } = await getAppContext(context);

  const rate = await checkEdgeRateLimit(kv, `auth:signup:${ip}`, 5, 60 * 60_000);
  if (!rate.allowed) {
    return context.redirect("/signup?error=rate_limited");
  }

  // Single-owner mode: lock registration once the first studio workspace exists
  // unless ALLOW_SIGNUP=true is explicitly set.
  if (!(await isSignupOpen(db, env))) {
    return context.redirect("/login?error=signup_closed");
  }

  const form = await context.request.formData();

  const turnstile = await verifyTurnstileToken(
    env,
    String(form.get("cf-turnstile-response") ?? ""),
    ip,
  );
  if (!turnstile.ok) {
    return context.redirect("/signup?error=turnstile_failed");
  }
  const parsed = signUpSchema.safeParse({
    name: String(form.get("name") ?? ""),
    email: String(form.get("email") ?? ""),
    password: String(form.get("password") ?? ""),
  });
  if (!parsed.success) {
    return context.redirect("/signup?error=signup_failed");
  }

  const { name, email, password } = parsed.data;

  try {
    await withNeonAuthContext(context, env, async (auth) => {
      const result = (await auth.signUp.email({ name, email, password })) as {
        data?: { user?: { id: string; name?: string | null; email?: string | null } | null } | null;
        error?: { message?: string } | null;
      };
      if (result.error) {
        throw new Error(result.error.message || "Could not create account");
      }

      let user = result.data?.user;
      if (!user?.id) {
        const session = await auth.getSession();
        user = (
          session as {
            data?: {
              user?: { id: string; name?: string | null; email?: string | null } | null;
            } | null;
          }
        )?.data?.user;
      }

      if (user?.id) {
        const workspace = await ensureWorkspaceForUser(
          db,
          {
            id: user.id,
            name: user.name || name,
            email: user.email || email,
          },
          env,
        );
        if (!workspace) {
          await auth.signOut().catch(() => {});
          throw new Error("signup_closed");
        }
        const sessionId = await readSessionId(auth);
        await recordSecurityEvent(db, {
          workspaceId: workspace.id,
          userId: user.id,
          type: "account_created",
          request: context.request,
          metadata: sessionId ? { sessionId } : undefined,
        });
      }
    });
    return context.redirect("/app");
  } catch (error) {
    if (error instanceof Error && error.message === "signup_closed") {
      return context.redirect("/login?error=signup_closed");
    }
    console.error("Sign-up failed", error);
    return context.redirect("/signup?error=signup_failed");
  }
};
