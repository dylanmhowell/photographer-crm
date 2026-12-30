import type { APIRoute } from "astro";
import { callSlotInvites, type CallSlotOffer } from "../../../../db/schema";
import { resolveBrand, wrapBrandedEmailHtml } from "../../../../lib/brand";
import { sendEmail } from "../../../../lib/email";
import { createClientToken, createId } from "../../../../lib/id";
import { getJobForWorkspace } from "../../../../lib/jobs";
import { requirePhotographer } from "../../../../lib/request";
import { getPrimaryCallBookingType } from "../../../../lib/scheduling";
import { checkRateLimit, escapeHtml } from "../../../../lib/security";
import { formatDateHeadingInTz, formatTimeInTz } from "../../../../lib/solar";
import { resolveStudioName } from "../../../../lib/studio";
import { recordProposalEvent } from "../../../../lib/tracking";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);

  const rate = checkRateLimit(
    `job:propose-call:${workspace.id}:${jobId}`,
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

  const form = await context.request.formData();
  const rawSlots = form
    .getAll("slot")
    .map((v) => String(v).trim())
    .filter(Boolean);
  const customMessage = String(form.get("message") ?? "").trim().slice(0, 1000);
  const includeProposalLink = form.get("includeProposalLink") === "on";

  const callType = await getPrimaryCallBookingType(db, workspace.id);
  const durationMinutes = callType?.durationMinutes ?? 30;

  const offers: CallSlotOffer[] = [];
  const seen = new Set<string>();
  for (const entry of rawSlots) {
    // Expected format: "<startsAtIso>|<endsAtIso>" or "<startsAtIso>"
    const [startIso, endIso] = entry.split("|");
    if (!startIso) continue;
    const start = new Date(startIso);
    if (Number.isNaN(start.getTime()) || start.getTime() < Date.now() - 60_000) continue;
    const end = endIso
      ? new Date(endIso)
      : new Date(start.getTime() + durationMinutes * 60_000);
    if (Number.isNaN(end.getTime()) || end <= start) continue;
    const key = start.toISOString();
    if (seen.has(key)) continue;
    seen.add(key);
    offers.push({
      id: createId().slice(0, 10),
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
    });
    if (offers.length >= 3) break;
  }

  if (offers.length === 0) {
    return context.redirect(`/app/jobs/${safeJobId}?notice=call_invite_invalid#schedule-call`);
  }

  offers.sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  const inviteId = createId();
  const token = createClientToken();
  const title = callType ? `${callType.name} — ${job.title}` : `Chat about ${job.title}`;
  const latestEnd = new Date(offers[offers.length - 1]!.endsAt);
  const expiresAt = new Date(latestEnd.getTime() + 24 * 3_600_000);

  await db.insert(callSlotInvites).values({
    id: inviteId,
    workspaceId: workspace.id,
    jobId: job.id,
    bookingTypeId: callType?.id ?? null,
    token,
    title,
    message: customMessage || null,
    slots: offers,
    expiresAt,
  });

  await recordProposalEvent(db, {
    workspaceId: workspace.id,
    jobId: job.id,
    type: "call_invite_sent",
    metadata: {
      inviteId,
      slotCount: offers.length,
    },
  });

  const studioName = resolveStudioName(workspace);
  const brand = resolveBrand(workspace);
  const timeZone = workspace.timezone || "America/Denver";
  const inviteBaseUrl = new URL(
    `/book/invite/${encodeURIComponent(token)}`,
    env.APP_URL,
  ).toString();
  const portalUrl = new URL(
    `/c/${encodeURIComponent(job.clientToken)}`,
    env.APP_URL,
  ).toString();

  const slotButtonsHtml = offers
    .map((slot) => {
      const startDate = new Date(slot.startsAt);
      const endDate = new Date(slot.endsAt);
      const label = `${formatDateHeadingInTz(startDate, timeZone)} · ${formatTimeInTz(startDate, timeZone)} – ${formatTimeInTz(endDate, timeZone)}`;
      const href = `${inviteBaseUrl}?slot=${encodeURIComponent(slot.id)}`;
      return `<p style="margin:0 0 10px;"><a href="${escapeHtml(href)}" style="display:block;text-align:center;background:${brand.accentColor};color:#ffffff;text-decoration:none;padding:12px 16px;border-radius:8px;font-weight:600;">${escapeHtml(label)}</a></p>`;
    })
    .join("\n");

  const fullBookingLink = callType
    ? new URL(
        `/book/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(callType.slug)}`,
        env.APP_URL,
      ).toString()
    : null;

  const subject = `Let's chat about ${job.title} — pick a time that works`;
  const html = wrapBrandedEmailHtml({
    brand,
    studioName,
    studioInfo: workspace,
    bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(job.client.name)},</p>
${customMessage ? `<p style="margin:0 0 14px;">${escapeHtml(customMessage).replace(/\r?\n/g, "<br />")}</p>` : `<p style="margin:0 0 14px;">I'd love to hop on a quick call to chat about your plans and answer any questions. Click any time below to book it right away (${escapeHtml(timeZone)}):</p>`}
<div style="margin:18px 0;">
${slotButtonsHtml}
</div>
${includeProposalLink ? `<p style="margin:16px 0 0;font-size:14px;">You can also review pricing &amp; proposal details anytime here: <a href="${escapeHtml(portalUrl)}" style="color:${brand.accentColor};font-weight:600;">View your proposal</a>.</p>` : ""}
${fullBookingLink ? `<p style="margin:14px 0 0;font-size:13px;color:#57534e;">None of those times work? <a href="${escapeHtml(fullBookingLink)}" style="color:${brand.accentColor};">See all open times or request a weekend slot</a>.</p>` : ""}`,
  });

  try {
    const result = await sendEmail(db, env, {
      workspaceId: workspace.id,
      jobId: job.id,
      kind: "call_invite",
      to: job.client.email,
      replyTo: workspace.contactEmail,
      subject,
      html,
    });
    const notice = result.sent ? "call_invite_sent" : "call_invite_logged";
    return context.redirect(`/app/jobs/${safeJobId}?notice=${notice}#schedule-call`);
  } catch (err) {
    console.error("Failed to send call invite email", err);
    return context.redirect(`/app/jobs/${safeJobId}?notice=call_invite_failed#schedule-call`);
  }
};
