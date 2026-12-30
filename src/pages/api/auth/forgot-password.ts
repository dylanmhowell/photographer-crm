import type { APIRoute } from "astro";
import {
  emailRateLimitKey,
  parseAccountEmail,
  rememberResetEmail,
  requestPasswordResetCode,
} from "../../../lib/account-security";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";
import { verifyTurnstileToken } from "../../../lib/turnstile";

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const { env, kv } = await getAppContext(context);
  const fail = (code: string) =>
    context.redirect(`/login/forgot-password?restart=1&error=${code}`);

  const ipRate = await checkEdgeRateLimit(kv, `auth:forgot:${ip}`, 5, 15 * 60_000);
  if (!ipRate.allowed) return fail("rate_limited");

  const form = await context.request.formData();
  const turnstile = await verifyTurnstileToken(
    env,
    String(form.get("cf-turnstile-response") ?? ""),
    ip,
  );
  if (!turnstile.ok) return fail("turnstile_failed");

  const email = parseAccountEmail(String(form.get("email") ?? ""));
  if (!email) return fail("reset_email_invalid");

  const emailRate = await checkEdgeRateLimit(
    kv,
    await emailRateLimitKey("auth:forgot", email),
    3,
    15 * 60_000,
  );
  if (!emailRate.allowed) return fail("rate_limited");

  const error = await requestPasswordResetCode(context, env, email);
  if (error) return fail(error);

  rememberResetEmail(context, email);
  return context.redirect("/login/forgot-password");
};
