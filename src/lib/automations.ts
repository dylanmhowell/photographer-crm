import { and, eq, ne } from "drizzle-orm";
import type { Db } from "../db";
import { jobs } from "../db/schema";
import {
  brandedPortalLink,
  resolveBrand,
  wrapBrandedEmailHtml,
} from "./brand";
import type { AppEnv } from "./env";
import { formatCents } from "./money";
import { addDays } from "./payments-schedule";
import { escapeHtml } from "./security";
import { sendEmail } from "./email";
import { sendSms } from "./sms";

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export async function runDailyAutomations(db: Db, env: AppEnv) {
  const today = startOfUtcDay(new Date());
  const activeJobs = await db.query.jobs.findMany({
    where: and(ne(jobs.status, "cancelled"), ne(jobs.status, "completed")),
    with: {
      client: true,
      workspace: true,
      payments: true,
      package: true,
    },
  });

  let questionnaires = 0;
  let reminders = 0;
  let smsSent = 0;

  for (const job of activeJobs) {
    if (!job.workspace || !job.client) continue;
    const portalUrl = new URL(
      `/c/${encodeURIComponent(job.clientToken)}`,
      env.APP_URL,
    ).toString();
    const daysBefore = job.automations.questionnaireDaysBefore;
    const studio = job.workspace.businessName || job.workspace.name;
    const brand = resolveBrand(job.workspace);
    const safeClientName = escapeHtml(job.client.name);
    const safeJobTitle = escapeHtml(job.title);

    if (
      daysBefore != null &&
      !job.questionnaireSentAt &&
      !job.questionnaireCompletedAt &&
      job.status === "booked"
    ) {
      const sendOn = startOfUtcDay(addDays(job.eventDate, -daysBefore));
      if (sendOn.getTime() <= today.getTime()) {
        await sendEmail(db, env, {
          workspaceId: job.workspaceId,
          jobId: job.id,
          kind: "questionnaire",
          to: job.client.email,
          subject: `Questionnaire for your upcoming session`,
          html: wrapBrandedEmailHtml({
            brand,
            studioName: studio,
            bodyHtml: `<p style="margin:0 0 12px;">Hi ${safeClientName},</p>
<p style="margin:0 0 12px;">Please fill out your questionnaire so we can prepare for ${safeJobTitle}.</p>
${brandedPortalLink(portalUrl, "Open your client portal", brand.accentColor)}`,
          }),
        });

        await db
          .update(jobs)
          .set({ questionnaireSentAt: new Date(), updatedAt: new Date() })
          .where(eq(jobs.id, job.id));
        questionnaires += 1;

        if (job.client.phone) {
          try {
            const sms = await sendSms(db, env, {
              workspaceId: job.workspaceId,
              jobId: job.id,
              kind: "questionnaire",
              to: job.client.phone,
              body: `${studio}: Please fill out your questionnaire for ${job.title}: ${portalUrl}`,
            });
            if (sms.sent) smsSent += 1;
          } catch (err) {
            console.error("Questionnaire SMS failed", { jobId: job.id, err });
          }
        }
      }
    }

    const finalPayment = job.payments.find(
      (p) => p.kind === "final" && p.status !== "completed" && p.dueAt,
    );
    if (finalPayment?.dueAt && !job.finalReminderSentAt) {
      const reminderDays = job.automations.finalReminderDaysBeforeDue ?? 7;
      const sendOn = startOfUtcDay(addDays(finalPayment.dueAt, -reminderDays));
      if (sendOn.getTime() <= today.getTime()) {
        const dueLabel = finalPayment.dueAt.toLocaleDateString("en-US", {
          month: "long",
          day: "numeric",
          year: "numeric",
        });
        const safeDueLabel = escapeHtml(dueLabel);
        await sendEmail(db, env, {
          workspaceId: job.workspaceId,
          jobId: job.id,
          kind: "final_payment_reminder",
          to: job.client.email,
          subject: `Reminder: final payment due soon`,
          html: wrapBrandedEmailHtml({
            brand,
            studioName: studio,
            bodyHtml: `<p style="margin:0 0 12px;">Hi ${safeClientName},</p>
<p style="margin:0 0 12px;">This is a reminder that your final payment of <strong>${escapeHtml(formatCents(finalPayment.amountCents))}</strong>
is due on ${safeDueLabel}.</p>
${brandedPortalLink(portalUrl, "Pay in your client portal", brand.accentColor)}`,
          }),
        });

        await db
          .update(jobs)
          .set({ finalReminderSentAt: new Date(), updatedAt: new Date() })
          .where(eq(jobs.id, job.id));
        reminders += 1;

        if (job.client.phone) {
          try {
            const sms = await sendSms(db, env, {
              workspaceId: job.workspaceId,
              jobId: job.id,
              kind: "final_payment_reminder",
              to: job.client.phone,
              body: `${studio}: Final payment of ${formatCents(finalPayment.amountCents)} is due ${dueLabel}. Pay here: ${portalUrl}`,
            });
            if (sms.sent) smsSent += 1;
          } catch (err) {
            console.error("Final reminder SMS failed", { jobId: job.id, err });
          }
        }
      }
    }
  }

  return { questionnaires, reminders, smsSent, scanned: activeJobs.length };
}
