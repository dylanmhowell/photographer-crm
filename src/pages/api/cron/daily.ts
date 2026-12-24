import type { APIRoute } from "astro";
import { runDailyAutomations } from "../../../lib/automations";
import { runInquiryFollowUps } from "../../../lib/inquiries";
import { getAppContext } from "../../../lib/request";
import { timingSafeEqual } from "../../../lib/security";

async function handleCron(context: Parameters<APIRoute>[0]) {
  const { db, env } = await getAppContext(context);
  const authHeader = context.request.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const providedSecret = match?.[1]?.trim();

  if (
    !env.CRON_SECRET ||
    !providedSecret ||
    !(await timingSafeEqual(providedSecret, env.CRON_SECRET))
  ) {
    return new Response("Unauthorized", { status: 401 });
  }

  const [result, followUps] = await Promise.all([
    runDailyAutomations(db, env),
    runInquiryFollowUps(db, env),
  ]);
  return Response.json({ ok: true, ...result, ...followUps });
}

export const POST: APIRoute = handleCron;
export const GET: APIRoute = handleCron;
