import type { APIRoute } from "astro";
import {
  applyProposalSelection,
  getJobByClientToken,
  isClientPortalExpired,
} from "../../../../lib/jobs";
import { getAppContext } from "../../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../../lib/security";

export const POST: APIRoute = async (context) => {
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);

  const ip = getClientIp(context.request);
  const { db, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(
    kv,
    `portal:proposal:${ip}:${token}`,
    20,
    10 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect(`/c/${safeToken}?notice=rate_limited`);
  }

  const job = await getJobByClientToken(db, token);
  if (!job || !job.workspace || !job.client) {
    return new Response("Not found", { status: 404 });
  }
  if (isClientPortalExpired(job)) {
    return new Response("Link expired", { status: 410 });
  }

  if (job.status === "cancelled" || job.status === "completed") {
    return context.redirect(`/c/${safeToken}?notice=job_cancelled`);
  }

  const form = await context.request.formData();
  const packageOptionId = String(form.get("packageOptionId") ?? "").trim();
  const addonIds = form
    .getAll("addonIds")
    .map((v) => String(v).trim())
    .filter(Boolean);

  const result = await applyProposalSelection(db, {
    job,
    packageOptionId,
    addonIds,
  });

  if (!result.ok) {
    if (result.reason === "package_required") {
      return context.redirect(
        `/c/${safeToken}?notice=proposal_package_required`,
      );
    }
    if (result.reason === "selection_locked") {
      return context.redirect(
        `/c/${safeToken}?notice=proposal_selection_locked`,
      );
    }
    return context.redirect(`/c/${safeToken}?notice=proposal_invalid_selection`);
  }

  return context.redirect(`/c/${safeToken}?notice=proposal_saved#contract`);
};
