import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { workspaces } from "../../../db/schema";
import {
  encryptSecretToken,
  exchangeGoogleCodeForTokens,
  isGoogleCalendarOAuthConfigured,
} from "../../../lib/google-calendar";
import { recordSecurityEvent } from "../../../lib/mfa";
import { requirePhotographer } from "../../../lib/request";
import { timingSafeEqual } from "../../../lib/security";

const OAUTH_STATE_COOKIE = "simple_crm_gcal_state";

export const GET: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  if (!isGoogleCalendarOAuthConfigured(env)) {
    return context.redirect("/app/scheduling?notice=google_not_configured");
  }

  const code = context.url.searchParams.get("code")?.trim();
  const returnedState = context.url.searchParams.get("state")?.trim();
  const oauthError = context.url.searchParams.get("error");
  const cookieRaw = context.cookies.get(OAUTH_STATE_COOKIE)?.value;
  context.cookies.delete(OAUTH_STATE_COOKIE, { path: "/" });

  if (oauthError || !code || !returnedState || !cookieRaw) {
    return context.redirect("/app/scheduling?notice=google_oauth_failed");
  }

  const expectedCookie = `${workspace.id}:${returnedState}`;
  const stateMatches = await timingSafeEqual(cookieRaw, expectedCookie);
  if (!stateMatches) {
    return context.redirect("/app/scheduling?notice=google_oauth_failed");
  }

  try {
    const tokens = await exchangeGoogleCodeForTokens(env, code);
    const switchedAccount = Boolean(
      tokens.email &&
        workspace.googleCalendarAccountEmail &&
        tokens.email.toLowerCase() !== workspace.googleCalendarAccountEmail.toLowerCase(),
    );
    const updatePayload: Partial<typeof workspaces.$inferInsert> = {
      googleCalendarAccountEmail: tokens.email ?? workspace.googleCalendarAccountEmail,
      googleCalendarSelectedIds:
        !switchedAccount &&
        workspace.googleCalendarSelectedIds &&
        workspace.googleCalendarSelectedIds.length
          ? workspace.googleCalendarSelectedIds
          : ["primary"],
      googleCalendarWriteId:
        !switchedAccount && workspace.googleCalendarWriteId
          ? workspace.googleCalendarWriteId
          : "primary",
      updatedAt: new Date(),
    };

    if (tokens.refreshToken) {
      updatePayload.googleCalendarRefreshTokenEnc = await encryptSecretToken(
        tokens.refreshToken,
        env,
      );
    }

    if (!updatePayload.googleCalendarRefreshTokenEnc && !workspace.googleCalendarRefreshTokenEnc) {
      return context.redirect("/app/scheduling?notice=google_oauth_failed");
    }

    await db
      .update(workspaces)
      .set(updatePayload)
      .where(eq(workspaces.id, workspace.id));

    await recordSecurityEvent(db, {
      workspaceId: workspace.id,
      userId: user.id,
      type: "google_connected",
      request: context.request,
      metadata: { accountEmail: tokens.email ?? null },
    });

    return context.redirect("/app/scheduling?notice=google_connected");
  } catch (err) {
    console.error("Google OAuth callback error", err);
    return context.redirect("/app/scheduling?notice=google_oauth_failed");
  }
};
