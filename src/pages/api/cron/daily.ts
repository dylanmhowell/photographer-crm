import type { APIRoute } from "astro";
import { runDailyAutomations } from "../../../lib/automations";
import { getAppContext } from "../../../lib/request";

export const GET: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);
  const secret = context.request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!env.CRON_SECRET || secret !== env.CRON_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  const result = await runDailyAutomations(db, env);
  return Response.json({ ok: true, ...result });
};
