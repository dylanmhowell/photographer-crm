import type { APIRoute } from "astro";
import {
  emailRateLimitKey,
  readResetEmail,
  resetPasswordWithCode,
  validateNewPassword,
} from "../../../lib/account-security";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const { env, db, kv } = await getAppContext(context);
  const fail = (code: string) => context.redirect(`/login/forgot-password?error=${code}`);

  const email = readResetEmail(context);
  if (!email) return fail("reset_expired");

  const form = await context.request.formData();
  const newPassword = String(form.get("newPassword") ?? "");
  const invalid = validateNewPassword(newPassword, String(form.get("confirmPassword") ?? ""));
  if (invalid) return fail(invalid);

  const ipRate = await checkEdgeRateLimit(kv, `auth:reset:${ip}`, 10, 15 * 60_000);
  if (!ipRate.allowed) return fail("rate_limited");
  const emailRate = await checkEdgeRateLimit(
    kv,
    await emailRateLimitKey("auth:reset", email),
    10,
    15 * 60_000,
  );
  if (!emailRate.allowed) return fail("rate_limited");

  const error = await resetPasswordWithCode(context, db, env, {
    email,
    code: String(form.get("code") ?? ""),
    newPassword,
  });
  if (error === "reset_code_locked") {
    return context.redirect(`/login/forgot-password?restart=1&error=${error}`);
  }
  if (error) return fail(error);
  return context.redirect("/login?notice=password_reset_done");
};
