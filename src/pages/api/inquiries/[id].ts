import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { inquiries, jobs, type InquiryStatus } from "../../../db/schema";
import {
  buildInquiryDraft,
  normalizeInquirySource,
  parseSlotSelections,
  sendInquiryReply,
  type SmsTiming,
} from "../../../lib/inquiries";
import { requirePhotographer } from "../../../lib/request";
import { checkRateLimit } from "../../../lib/security";

const STATUS_VALUES: InquiryStatus[] = ["new", "replied", "call_booked", "booked", "lost", "spam"];

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const id = context.params.id!;
  const base = `/app/inquiries/${encodeURIComponent(id)}`;
  const inquiry = await db.query.inquiries.findFirst({
    where: and(eq(inquiries.id, id), eq(inquiries.workspaceId, workspace.id)),
  });
  if (!inquiry) return context.redirect("/app/inquiries");

  const form = await context.request.formData();
  const action = String(form.get("action") ?? "");
  const now = new Date();
  const update = (values: Partial<typeof inquiries.$inferInsert>) =>
    db
      .update(inquiries)
      .set({ ...values, updatedAt: now })
      .where(and(eq(inquiries.id, id), eq(inquiries.workspaceId, workspace.id)));

  const readReply = () => ({
    subject: String(form.get("subject") ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200),
    body: String(form.get("body") ?? "").trim().slice(0, 20_000),
    smsBody: String(form.get("smsBody") ?? "").trim().slice(0, 1_600) || null,
    slots: parseSlotSelections(form.getAll("slot").map((v) => String(v))),
  });

  switch (action) {
    case "send": {
      const rate = checkRateLimit(`inquiry:send:${workspace.id}:${id}`, 5, 10 * 60_000);
      if (!rate.allowed) return context.redirect(`${base}?notice=rate_limited`);

      const reply = readReply();
      if (!reply.subject || !reply.body) {
        return context.redirect(`${base}?notice=inquiry_reply_required`);
      }
      if (reply.slots.length === 0) {
        await update({ draftSubject: reply.subject, draftBody: reply.body, draftSmsBody: reply.smsBody });
        return context.redirect(`${base}?notice=inquiry_slots_required#reply`);
      }
      const timingRaw = String(form.get("smsTiming") ?? "now");
      const smsTiming: SmsTiming =
        timingRaw === "next_day" || timingRaw === "none" ? timingRaw : "now";

      try {
        const result = await sendInquiryReply({
          db,
          env,
          workspace,
          inquiry,
          ...reply,
          smsTiming,
        });
        if (!result.emailSent) return context.redirect(`${base}?notice=inquiry_logged`);
        const notice =
          result.sms === "sent"
            ? "inquiry_sent_sms"
            : result.sms === "queued"
              ? "inquiry_sent_sms_queued"
              : result.sms === "manual"
                ? "inquiry_sent_sms_manual"
                : result.sms === "failed"
                  ? "inquiry_sent_sms_failed"
                  : "inquiry_sent";
        return context.redirect(`${base}?notice=${notice}`);
      } catch (err) {
        console.error("Failed to send inquiry reply", err);
        return context.redirect(`${base}?notice=inquiry_send_failed#reply`);
      }
    }

    case "save_draft": {
      const reply = readReply();
      await update({
        draftSubject: reply.subject || inquiry.draftSubject,
        draftBody: reply.body || inquiry.draftBody,
        draftSmsBody: reply.smsBody,
        ...(reply.slots.length ? { draftSlots: reply.slots } : {}),
      });
      return context.redirect(`${base}?notice=inquiry_draft_saved#reply`);
    }

    case "regenerate": {
      const templateId = String(form.get("templateId") ?? "").trim() || null;
      const draft = await buildInquiryDraft({
        db,
        env,
        workspace,
        inquiry,
        emailTemplateId: templateId,
      });
      await update({
        dateCheck: draft.dateCheck,
        draftTemplateId: draft.templateId,
        draftSubject: draft.subject,
        draftBody: draft.body,
        draftSmsBody: draft.smsBody,
        draftSlots: draft.slots,
      });
      return context.redirect(`${base}?notice=inquiry_draft_regenerated#reply`);
    }

    case "status": {
      const status = String(form.get("status") ?? "") as InquiryStatus;
      if (!STATUS_VALUES.includes(status)) return context.redirect(base);
      const lostReason = String(form.get("lostReason") ?? "").trim().slice(0, 300) || null;
      await update({
        status,
        lostReason: status === "lost" ? lostReason : null,
        bookedAt: status === "booked" ? (inquiry.bookedAt ?? now) : inquiry.bookedAt,
        callBookedAt:
          status === "call_booked" ? (inquiry.callBookedAt ?? now) : inquiry.callBookedAt,
        ...(status === "lost" || status === "spam" || status === "booked"
          ? { smsFollowUpDueAt: null }
          : {}),
      });
      return context.redirect(`${base}?notice=inquiry_updated`);
    }

    case "details": {
      const source = normalizeInquirySource(String(form.get("source") ?? ""));
      const jobId = String(form.get("jobId") ?? "").trim();
      let linkedJobId: string | null = inquiry.jobId;
      let promoteBooked = false;
      if (jobId === "") {
        linkedJobId = null;
      } else if (jobId !== inquiry.jobId) {
        const job = await db.query.jobs.findFirst({
          where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspace.id)),
          columns: { id: true, status: true },
        });
        linkedJobId = job?.id ?? inquiry.jobId;
        if (job && (job.status === "booked" || job.status === "completed")) {
          promoteBooked = true;
        }
      }
      await update({
        source: source ?? inquiry.source,
        sourceDetail:
          String(form.get("sourceDetail") ?? "").trim().slice(0, 500) || null,
        jobId: linkedJobId,
        ...(promoteBooked
          ? {
              status: "booked",
              bookedAt: inquiry.bookedAt ?? now,
              smsFollowUpDueAt: null,
            }
          : {}),
      });
      return context.redirect(`${base}?notice=inquiry_updated`);
    }

    case "sms_sent_manually":
      await update({ smsFollowUpSentAt: now, smsFollowUpDueAt: null });
      return context.redirect(`${base}?notice=inquiry_sms_marked`);

    case "cancel_sms":
      await update({ smsFollowUpDueAt: null });
      return context.redirect(`${base}?notice=inquiry_sms_cancelled`);

    case "delete":
      await db
        .delete(inquiries)
        .where(and(eq(inquiries.id, id), eq(inquiries.workspaceId, workspace.id)));
      return context.redirect("/app/inquiries?notice=inquiry_deleted");

    default:
      return context.redirect(base);
  }
};
