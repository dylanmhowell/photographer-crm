import type { APIRoute } from "astro";
import { withNeonAuthContext } from "../../../lib/auth";
import { clearMfaVerifiedCookie } from "../../../lib/mfa";
import { getAppContext } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { env } = await getAppContext(context);
  clearMfaVerifiedCookie(context);
  try {
    await withNeonAuthContext(context, env, async (auth) => {
      await auth.signOut();
    });
  } catch {
    // Still clear the local session UI by redirecting home.
  }
  return context.redirect("/login");
};
