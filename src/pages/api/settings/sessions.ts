import type { APIRoute } from "astro";
import { revokeOtherSessions, revokeSessionById } from "../../../lib/account-security";
import { isDemoUserEmail } from "../../../lib/env";
import { requirePhotographer } from "../../../lib/request";
import { checkEdgeRateLimit } from "../../../lib/security";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env, kv } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }
  const back = (query: string) => context.redirect(`/app/settings/security${query}`);

  if (isDemoUserEmail(user.email, env)) return back("?error=account_demo_blocked");

  const rate = await checkEdgeRateLimit(kv, `auth:sessions:${user.id}`, 20, 15 * 60_000);
  if (!rate.allowed) return back("?error=rate_limited");

  const form = await context.request.formData();
  const action = String(form.get("action") ?? "");
  const actor = { userId: user.id, workspaceId: workspace.id };

  if (action === "revoke_others") {
    const error = await revokeOtherSessions(context, db, env, actor);
    return back(error ? `?error=${error}` : "?notice=other_sessions_revoked");
  }
  if (action === "revoke") {
    const sessionId = String(form.get("sessionId") ?? "").slice(0, 128);
    const error = await revokeSessionById(context, db, env, actor, sessionId);
    return back(error ? `?error=${error}` : "?notice=session_revoked");
  }
  return back("");
};
