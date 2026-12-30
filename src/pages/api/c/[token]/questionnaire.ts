import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import {
  getJobByClientToken,
  isClientPortalExpired,
} from "../../../../lib/jobs";
import { DEFAULT_QUESTIONNAIRE } from "../../../../lib/payments-schedule";
import { getAppContext } from "../../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../../lib/security";
import {
  recordProposalEvent,
  sanitizeUserAgent,
} from "../../../../lib/tracking";

const MAX_ANSWER_LENGTH = 2_000;

export const POST: APIRoute = async (context) => {
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);

  const ip = getClientIp(context.request);
  const { db, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(
    kv,
    `portal:questionnaire:${ip}:${token}`,
    10,
    10 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect(`/c/${safeToken}?notice=rate_limited`);
  }

  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });
  if (isClientPortalExpired(job)) return new Response("Link expired", { status: 410 });

  if (job.status === "cancelled") {
    return context.redirect(`/c/${safeToken}?notice=job_cancelled`);
  }
  if (job.status === "completed") {
    return context.redirect(`/c/${safeToken}?notice=job_completed`);
  }

  if (job.questionnaireCompletedAt) {
    return context.redirect(
      `/c/${safeToken}?notice=questionnaire_already_submitted`,
    );
  }

  const template =
    job.proposalSnapshot?.questionnaireTemplate ??
    job.package?.questionnaireTemplate ??
    DEFAULT_QUESTIONNAIRE;
  const allowedIds = new Set(template.map((q) => q.id));

  const form = await context.request.formData();
  const answers: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;

  for (const [key, value] of form.entries()) {
    if (!allowedIds.has(key)) continue;
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    answers[key] = trimmed.slice(0, MAX_ANSWER_LENGTH);
  }

  if (Object.keys(answers).length === 0) {
    return context.redirect(`/c/${safeToken}?notice=questionnaire_invalid`);
  }

  await db
    .update(jobs)
    .set({
      questionnaireAnswers: { ...answers },
      questionnaireCompletedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, job.id));

  try {
    await recordProposalEvent(db, {
      workspaceId: job.workspaceId,
      jobId: job.id,
      type: "questionnaire_submitted",
      ip,
      userAgent: sanitizeUserAgent(context.request),
    });
  } catch (err) {
    console.error("Failed to log questionnaire_submitted event", err);
  }

  return context.redirect(`/c/${safeToken}?notice=questionnaire_submitted`);
};
