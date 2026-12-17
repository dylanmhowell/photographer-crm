import { and, eq, ne } from "drizzle-orm";
import type { Db } from "../db";
import { jobs } from "../db/schema";
import type { AppEnv } from "./env";
import { formatCents } from "./money";
import { addDays } from "./payments-schedule";
import { sendEmail } from "./email";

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

  for (const job of activeJobs) {
    if (!job.workspace || !job.client) continue;
    const portalUrl = new URL(`/c/${job.clientToken}`, env.APP_URL).toString();
    const daysBefore = job.automations.questionnaireDaysBefore;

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
          html: `<p>Hi ${job.client.name},</p>
<p>Please fill out your questionnaire so we can prepare for ${job.title}.</p>
<p><a href="${portalUrl}">Open your client portal</a></p>`,
        });
        await db
          .update(jobs)
          .set({ questionnaireSentAt: new Date(), updatedAt: new Date() })
          .where(eq(jobs.id, job.id));
        questionnaires += 1;
      }
    }

    const finalPayment = job.payments.find(
      (p) => p.kind === "final" && p.status !== "completed" && p.dueAt,
    );
    if (finalPayment?.dueAt && !job.finalReminderSentAt) {
      const reminderDays = job.automations.finalReminderDaysBeforeDue ?? 7;
      const sendOn = startOfUtcDay(addDays(finalPayment.dueAt, -reminderDays));
      if (sendOn.getTime() <= today.getTime()) {
        await sendEmail(db, env, {
          workspaceId: job.workspaceId,
          jobId: job.id,
          kind: "final_payment_reminder",
          to: job.client.email,
          subject: `Reminder: final payment due soon`,
          html: `<p>Hi ${job.client.name},</p>
<p>This is a reminder that your final payment of <strong>${formatCents(finalPayment.amountCents)}</strong>
is due on ${finalPayment.dueAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.</p>
<p><a href="${portalUrl}">Pay in your client portal</a></p>`,
        });
        await db
          .update(jobs)
          .set({ finalReminderSentAt: new Date(), updatedAt: new Date() })
          .where(eq(jobs.id, job.id));
        reminders += 1;
      }
    }
  }

  return { questionnaires, reminders, scanned: activeJobs.length };
}
