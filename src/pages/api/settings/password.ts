import type { APIRoute } from "astro";
import { changeAccountPassword, validateNewPassword } from "../../../lib/account-security";
import { isDemoUserEmail } from "../../../lib/env";
import { requirePhotographer } from "../../../lib/request";
import { checkEdgeRateLimit } from "../../../lib/security";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env, kv } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }
  const fail = (code: string) => context.redirect(`/app/settings/security?error=${code}`);

  if (isDemoUserEmail(user.email, env)) return fail("account_demo_blocked");

  const form = await context.request.formData();
  const currentPassword = String(form.get("currentPassword") ?? "");
  const newPassword = String(form.get("newPassword") ?? "");
  const invalid = validateNewPassword(newPassword, String(form.get("confirmPassword") ?? ""));
  if (invalid) return fail(invalid);

  const rate = await checkEdgeRateLimit(kv, `auth:password:${user.id}`, 5, 15 * 60_000);
  if (!rate.allowed) return fail("rate_limited");

  const result = await changeAccountPassword(context, db, env, {
    user,
    workspace,
    currentPassword,
    newPassword,
  });
  if (!result.ok) {
    return result.error === "signed_out" ? context.redirect("/login") : fail(result.error);
  }
  return context.redirect(
    result.signedIn
      ? "/app/settings/security?notice=password_changed"
      : "/login?notice=password_changed_sign_in",
  );
};
