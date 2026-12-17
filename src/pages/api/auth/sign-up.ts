import type { APIRoute } from "astro";
import { withNeonAuthContext } from "../../../lib/auth";
import { getAppContext } from "../../../lib/request";
import { ensureWorkspaceForUser } from "../../../lib/workspace";

export const POST: APIRoute = async (context) => {
  const form = await context.request.formData();
  const name = String(form.get("name") ?? "");
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const { env, db } = await getAppContext(context);

  try {
    await withNeonAuthContext(context, env, async (auth) => {
      const result = await auth.signUp.email({ name, email, password });
      if ((result as { error?: { message?: string } }).error) {
        throw new Error(
          (result as { error?: { message?: string } }).error?.message ||
            "Could not create account",
        );
      }

      const session = await auth.getSession();
      const user = (session as { data?: { user?: { id: string; name: string; email: string } } })
        ?.data?.user;
      if (user?.id) {
        await ensureWorkspaceForUser(db, {
          id: user.id,
          name: user.name || name,
          email: user.email || email,
        });
      }
    });
    return context.redirect("/app");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create account";
    return context.redirect(`/signup?error=${encodeURIComponent(message)}`);
  }
};
