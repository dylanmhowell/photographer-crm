import type { APIRoute } from "astro";
import {
  buildGoogleOAuthUrl,
  isGoogleCalendarOAuthConfigured,
} from "../../../lib/google-calendar";
import { createClientToken } from "../../../lib/id";
import { requirePhotographer } from "../../../lib/request";

const OAUTH_STATE_COOKIE = "simple_crm_gcal_state";

export const GET: APIRoute = async (context) => {
  const { user, workspace, env } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  if (!isGoogleCalendarOAuthConfigured(env)) {
    return context.redirect("/app/scheduling?notice=google_not_configured");
  }

  const state = createClientToken();
  const isSecure = context.url.protocol === "https:";
  context.cookies.set(OAUTH_STATE_COOKIE, `${workspace.id}:${state}`, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    maxAge: 600,
  });

  return context.redirect(buildGoogleOAuthUrl(env, state));
};
