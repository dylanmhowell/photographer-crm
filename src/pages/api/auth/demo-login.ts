import type { APIRoute } from "astro";
import { withNeonAuthContext } from "../../../lib/auth";
import { seedDemoWorkspaceData } from "../../../lib/demo";
import { isDemoLoginEnabled } from "../../../lib/env";
import { getAppContext } from "../../../lib/request";
import { checkRateLimit, getClientIp } from "../../../lib/security";
import { ensureWorkspaceForUser } from "../../../lib/workspace";

type AuthResultLike = { error?: { message?: string } };
type SessionResultLike = {
  data?: { user?: { id: string; name?: string | null; email?: string | null } };
};

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`auth:demo:${ip}`, 20, 15 * 60_000);
  if (!rate.allowed) {
    return context.redirect("/login?error=rate_limited");
  }

  const { env, db } = await getAppContext(context);
  if (!isDemoLoginEnabled(env)) {
    return context.redirect("/login?error=demo_disabled");
  }

  const email = env.DEMO_EMAIL!.trim();
  const password = env.DEMO_PASSWORD!;
  const studioName = env.DEMO_STUDIO_NAME?.trim() || "Cedar & Light Photography";

  try {
    await withNeonAuthContext(context, env, async (auth) => {
      const signInResult = (await auth.signIn.email({
        email,
        password,
      })) as AuthResultLike;

      if (signInResult?.error) {
        // Auto-bootstrap the dedicated demo user on first visit while public signup stays closed.
        const signUpResult = (await auth.signUp.email({
          name: studioName,
          email,
          password,
        })) as AuthResultLike;

        if (signUpResult?.error) {
          throw new Error(
            signUpResult.error.message ||
              signInResult.error.message ||
              "Demo sign-in failed",
          );
        }
      }

      let session = (await auth.getSession()) as SessionResultLike;
      let user = session?.data?.user;

      if (!user?.id) {
        const retry = (await auth.signIn.email({
          email,
          password,
        })) as AuthResultLike;
        if (retry?.error) {
          throw new Error(retry.error.message || "Demo session could not be created");
        }
        session = (await auth.getSession()) as SessionResultLike;
        user = session?.data?.user;
      }

      if (!user?.id) {
        throw new Error("Demo user session missing");
      }

      const workspace = await ensureWorkspaceForUser(
        db,
        {
          id: user.id,
          name: user.name || studioName,
          email: user.email || email,
        },
        env,
      );

      if (!workspace) {
        await auth.signOut().catch(() => {});
        throw new Error("Demo workspace could not be provisioned");
      }

      await seedDemoWorkspaceData(db, workspace.id, env.DEMO_STUDIO_NAME);
    });

    return context.redirect("/app");
  } catch (error) {
    console.error("Demo login failed", error);
    return context.redirect("/login?error=demo_login_failed");
  }
};
