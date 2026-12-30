import type { APIRoute } from "astro";
import {
  brandedPortalLink,
  resolveBrand,
  wrapBrandedEmailHtml,
} from "../../../../lib/brand";
import { sendEmail } from "../../../../lib/email";
import { getJobForWorkspace } from "../../../../lib/jobs";
import { requirePhotographer } from "../../../../lib/request";
import { checkRateLimit, escapeHtml } from "../../../../lib/security";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);

  const rate = checkRateLimit(
    `job:send-proposal:${workspace.id}:${jobId}`,
    10,
    10 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect(`/app/jobs/${safeJobId}?notice=rate_limited`);
  }

  const job = await getJobForWorkspace(db, workspace.id, jobId);
  if (!job || !job.client) {
    return context.redirect("/app/jobs");
  }

  if (job.status === "cancelled") {
    return context.redirect(`/app/jobs/${safeJobId}?notice=job_cancelled`);
  }

  const studioName = workspace.businessName?.trim() || workspace.name;
  const brand = resolveBrand(workspace);
  const portalUrl = new URL(
    `/c/${encodeURIComponent(job.clientToken)}`,
    env.APP_URL,
  ).toString();

  const eventDateLabel = job.eventDate.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: workspace.timezone,
  });

  const subject = `Your proposal from ${studioName}: ${job.title}`;
  const html = wrapBrandedEmailHtml({
    brand,
    studioName,
    studioInfo: workspace,
    bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(job.client.name)},</p>
<p style="margin:0 0 12px;">Your proposal for <strong>${escapeHtml(job.title)}</strong> (${escapeHtml(eventDateLabel)}) is ready to review, sign, and book.</p>
${brandedPortalLink(portalUrl, "View your proposal", brand.accentColor)}
<p style="margin:12px 0 0;font-size:13px;color:#57534e;">If the button above doesn’t work, copy and paste this link into your browser:<br/><a href="${escapeHtml(portalUrl)}" style="color:${brand.accentColor};">${escapeHtml(portalUrl)}</a></p>`,
  });

  try {
    const result = await sendEmail(db, env, {
      workspaceId: workspace.id,
      jobId: job.id,
      kind: "proposal",
      to: job.client.email,
      replyTo: workspace.contactEmail,
      subject,
      html,
    });

    const notice = result.sent ? "proposal_emailed" : "proposal_email_logged";
    return context.redirect(`/app/jobs/${safeJobId}?notice=${notice}`);
  } catch (err) {
    console.error("Failed to send proposal email", { jobId: job.id, err });
    return context.redirect(
      `/app/jobs/${safeJobId}?notice=proposal_email_failed`,
    );
  }
};
