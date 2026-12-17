import type { APIRoute } from "astro";
import { proxyNeonAuthRequest } from "../../../lib/auth";
import { getAppContext } from "../../../lib/request";
import { checkRateLimit, getClientIp } from "../../../lib/security";
import { isSignupOpen } from "../../../lib/workspace";

export const ALL: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`auth:proxy:${ip}`, 30, 60_000);
  if (!rate.allowed) {
    return new Response("Too many requests", {
      status: 429,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  const { env, db } = await getAppContext(context);
  const path = context.params.all;
  const segments = typeof path === "string" ? path.split("/") : path;
  const joinedPath = (segments ?? []).join("/").toLowerCase();

  // Block direct Neon Auth sign-up endpoints when single-owner mode has closed registration.
  if (joinedPath.includes("sign-up") && !(await isSignupOpen(db, env))) {
    return Response.json(
      { error: "Account registration is closed on this instance." },
      { status: 403 },
    );
  }

  return proxyNeonAuthRequest(context.request, segments, env);
};
