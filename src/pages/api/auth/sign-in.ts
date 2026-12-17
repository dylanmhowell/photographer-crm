import type { APIRoute } from "astro";
import { withNeonAuthContext } from "../../../lib/auth";
import { getAppContext } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const form = await context.request.formData();
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const { env } = await getAppContext(context);

  try {
    await withNeonAuthContext(context, env, async (auth) => {
      const result = await auth.signIn.email({ email, password });
      if ((result as { error?: { message?: string } }).error) {
        throw new Error(
          (result as { error?: { message?: string } }).error?.message ||
            "Invalid email or password",
        );
      }
    });
    return context.redirect("/app");
  } catch {
    return context.redirect("/login?error=Invalid%20email%20or%20password");
  }
};
