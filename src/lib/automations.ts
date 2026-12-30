import { and, eq, inArray, like, or } from "drizzle-orm";
import type { Db } from "../db";
import { emailLog, jobs, type MessageTemplate } from "../db/schema";
import { resolveBrand } from "./brand";
import { sendEmail } from "./email";
import type { AppEnv } from "./env";
import { addDays } from "./payments-schedule";
import { sendSms } from "./sms";
import {
  buildJobTemplateVars,
  listWorkspaceTemplates,
  renderBrandedTemplateEmail,
  renderEmailSubject,
  renderMessageText,
} from "./templates";

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export async function runDailyAutomations(db: Db, env: AppEnv) {
  const today = startOfUtcDay(new Date());
  // Only booked and completed jobs can ever trigger questionnaires, final reminders, or post-event messages.
  const activeJobs = await db.query.jobs.findMany({
    where: inArray(jobs.status, ["booked", "completed"]),
    with: {
      client: true,
      workspace: true,
      payments: true,
      package: true,
    },
  });

  // Load templates once per workspace (ensuring built-in defaults exist).
  const workspaceIds = [...new Set(activeJobs.map((j) => j.workspaceId))];
  const templatesByWorkspace = new Map<string, MessageTemplate[]>();
  await Promise.all(
    workspaceIds.map(async (workspaceId) => {
      const list = await listWorkspaceTemplates(db, workspaceId);
      templatesByWorkspace.set(
        workspaceId,
        list.filter((t) => t.enabled),
      );
    }),
  );

  // Preload sent custom-template delivery keys to guarantee idempotency across cron runs.
  const activeJobIds = activeJobs.map((j) => j.id);
  const sentKeys = new Set<string>();
  if (activeJobIds.length > 0) {
    const existingLogs = await db
      .select({ jobId: emailLog.jobId, kind: emailLog.kind })
      .from(emailLog)
      .where(
        and(
          inArray(emailLog.jobId, activeJobIds),
          or(like(emailLog.kind, "template:%"), like(emailLog.kind, "sms:template:%")),
        ),
      );
    for (const row of existingLogs) {
      if (row.jobId) {
        sentKeys.add(`${row.jobId}::${row.kind}`);
      }
    }
  }

  let questionnaires = 0;
  let reminders = 0;
  let customEmails = 0;
  let smsSent = 0;

  for (const job of activeJobs) {
    if (!job.workspace || !job.client) continue;
    const workspaceTemplates = templatesByWorkspace.get(job.workspaceId) ?? [];
    if (workspaceTemplates.length === 0) continue;

    const portalUrl = new URL(
      `/c/${encodeURIComponent(job.clientToken)}`,
      env.APP_URL,
    ).toString();
    const studio = job.workspace.businessName || job.workspace.name;
    const brand = resolveBrand(job.workspace);
    const isCompleted = job.status === "completed";

    // 1. Built-in / package-driven: Questionnaire reminder
    const daysBefore = job.automations.questionnaireDaysBefore;
    if (
      !isCompleted &&
      daysBefore != null &&
      !job.questionnaireSentAt &&
      !job.questionnaireCompletedAt &&
      job.status === "booked"
    ) {
      const sendOn = startOfUtcDay(addDays(job.eventDate, -daysBefore));
      if (sendOn.getTime() <= today.getTime()) {
        const qTemplates = workspaceTemplates.filter(
          (t) => t.trigger === "questionnaire",
        );
        if (qTemplates.length > 0) {
          const vars = buildJobTemplateVars({
            studio: job.workspace,
            timezone: job.workspace.timezone,
            clientName: job.client.name,
            jobTitle: job.title,
            packageName: job.package?.name,
            eventDate: job.eventDate,
            packageTotalCents: job.packageTotalCents,
            payments: job.payments,
            portalUrl,
          });

          let processedAny = false;

          for (const tpl of qTemplates) {
            if (tpl.channel === "email") {
              try {
                const subject =
                  renderEmailSubject(
                    tpl.subject || "Questionnaire for your upcoming session",
                    vars,
                  ) || "Questionnaire for your upcoming session";
                await sendEmail(db, env, {
                  workspaceId: job.workspaceId,
                  jobId: job.id,
                  kind: "questionnaire",
                  to: job.client.email,
                  replyTo: job.workspace.contactEmail,
                  subject,
                  html: renderBrandedTemplateEmail({
                    brand,
                    studioName: studio,
                    studioInfo: job.workspace,
                    bodyTemplate: tpl.body,
                    ctaLabel: tpl.ctaLabel,
                    portalUrl,
                    vars,
                  }),
                });
                processedAny = true;
              } catch (err) {
                console.error("Questionnaire email failed", {
                  jobId: job.id,
                  templateId: tpl.id,
                  err,
                });
              }
            } else if (tpl.channel === "sms" && job.client.phone) {
              try {
                const sms = await sendSms(db, env, {
                  workspaceId: job.workspaceId,
                  jobId: job.id,
                  kind: "questionnaire",
                  to: job.client.phone,
                  body: renderMessageText(tpl.body, vars),
                });
                if (sms.sent) {
                  smsSent += 1;
                  processedAny = true;
                }
              } catch (err) {
                console.error("Questionnaire SMS failed", {
                  jobId: job.id,
                  templateId: tpl.id,
                  err,
                });
              }
            }
          }

          if (processedAny) {
            await db
              .update(jobs)
              .set({ questionnaireSentAt: new Date(), updatedAt: new Date() })
              .where(eq(jobs.id, job.id));
            questionnaires += 1;
          }
        }
      }
    }

    // 2. Built-in / package-driven: Final payment reminder (only for booked jobs with pending final payment)
    const finalPayment = job.payments.find(
      (p) => p.kind === "final" && p.status === "pending" && p.dueAt,
    );
    if (job.status === "booked" && finalPayment?.dueAt && !job.finalReminderSentAt) {
      const reminderDays = job.automations.finalReminderDaysBeforeDue ?? 7;
      const sendOn = startOfUtcDay(addDays(finalPayment.dueAt, -reminderDays));
      if (sendOn.getTime() <= today.getTime()) {
        const rTemplates = workspaceTemplates.filter(
          (t) => t.trigger === "final_payment_reminder",
        );
        if (rTemplates.length > 0) {
          const vars = buildJobTemplateVars({
            studio: job.workspace,
            timezone: job.workspace.timezone,
            clientName: job.client.name,
            jobTitle: job.title,
            packageName: job.package?.name,
            eventDate: job.eventDate,
            packageTotalCents: job.packageTotalCents,
            payments: job.payments,
            portalUrl,
            focusPayment: finalPayment,
          });

          let processedAny = false;

          for (const tpl of rTemplates) {
            if (tpl.channel === "email") {
              try {
                const subject =
                  renderEmailSubject(
                    tpl.subject || "Reminder: final payment due soon",
                    vars,
                  ) || "Reminder: final payment due soon";
                await sendEmail(db, env, {
                  workspaceId: job.workspaceId,
                  jobId: job.id,
                  kind: "final_payment_reminder",
                  to: job.client.email,
                  replyTo: job.workspace.contactEmail,
                  subject,
                  html: renderBrandedTemplateEmail({
                    brand,
                    studioName: studio,
                    studioInfo: job.workspace,
                    bodyTemplate: tpl.body,
                    ctaLabel: tpl.ctaLabel,
                    portalUrl,
                    vars,
                  }),
                });
                processedAny = true;
              } catch (err) {
                console.error("Final reminder email failed", {
                  jobId: job.id,
                  templateId: tpl.id,
                  err,
                });
              }
            } else if (tpl.channel === "sms" && job.client.phone) {
              try {
                const sms = await sendSms(db, env, {
                  workspaceId: job.workspaceId,
                  jobId: job.id,
                  kind: "final_payment_reminder",
                  to: job.client.phone,
                  body: renderMessageText(tpl.body, vars),
                });
                if (sms.sent) {
                  smsSent += 1;
                  processedAny = true;
                }
              } catch (err) {
                console.error("Final reminder SMS failed", {
                  jobId: job.id,
                  templateId: tpl.id,
                  err,
                });
              }
            }
          }

          if (processedAny) {
            await db
              .update(jobs)
              .set({ finalReminderSentAt: new Date(), updatedAt: new Date() })
              .where(eq(jobs.id, job.id));
            reminders += 1;
          }
        }
      }
    }

    // 3. Custom scheduled templates: before_event & after_event
    const customTimedTemplates = workspaceTemplates.filter(
      (t) =>
        (t.trigger === "before_event" || t.trigger === "after_event") &&
        t.offsetDays != null,
    );

    if (customTimedTemplates.length > 0) {
      const vars = buildJobTemplateVars({
        studio: job.workspace,
        timezone: job.workspace.timezone,
        clientName: job.client.name,
        jobTitle: job.title,
        packageName: job.package?.name,
        eventDate: job.eventDate,
        packageTotalCents: job.packageTotalCents,
        payments: job.payments,
        portalUrl,
        focusPayment: finalPayment ?? null,
      });

      for (const tpl of customTimedTemplates) {
        const eligibleStatus =
          tpl.trigger === "before_event"
            ? job.status === "booked"
            : job.status === "booked" || job.status === "completed";
        if (!eligibleStatus) continue;

        const offset = tpl.offsetDays ?? 0;
        const sendOn = startOfUtcDay(
          addDays(
            job.eventDate,
            tpl.trigger === "before_event" ? -offset : offset,
          ),
        );

        // Only fire once the target day has arrived, and never retroactively for
        // dates that had already passed before this template was created.
        const createdDay = startOfUtcDay(tpl.createdAt);
        if (
          sendOn.getTime() > today.getTime() ||
          sendOn.getTime() < createdDay.getTime()
        ) {
          continue;
        }

        const rawKind = `template:${tpl.id}`;
        const logKind = tpl.channel === "sms" ? `sms:${rawKind}` : rawKind;
        const deliveryKey = `${job.id}::${logKind}`;
        if (sentKeys.has(deliveryKey)) continue;

        if (tpl.channel === "email") {
          try {
            const subject =
              renderEmailSubject(tpl.subject || tpl.name, vars) || tpl.name;
            await sendEmail(db, env, {
              workspaceId: job.workspaceId,
              jobId: job.id,
              kind: rawKind,
              to: job.client.email,
              replyTo: job.workspace.contactEmail,
              subject,
              html: renderBrandedTemplateEmail({
                brand,
                studioName: studio,
                studioInfo: job.workspace,
                bodyTemplate: tpl.body,
                ctaLabel: tpl.ctaLabel,
                portalUrl,
                vars,
              }),
            });
            sentKeys.add(deliveryKey);
            customEmails += 1;
          } catch (err) {
            console.error("Custom template email failed", {
              jobId: job.id,
              templateId: tpl.id,
              err,
            });
          }
        } else if (tpl.channel === "sms" && job.client.phone) {
          try {
            const sms = await sendSms(db, env, {
              workspaceId: job.workspaceId,
              jobId: job.id,
              kind: rawKind,
              to: job.client.phone,
              body: renderMessageText(tpl.body, vars),
            });
            if (sms.sent) {
              sentKeys.add(deliveryKey);
              smsSent += 1;
            }
          } catch (err) {
            console.error("Custom template SMS failed", {
              jobId: job.id,
              templateId: tpl.id,
              err,
            });
          }
        }
      }
    }
  }

  return {
    questionnaires,
    reminders,
    customEmails,
    smsSent,
    scanned: activeJobs.length,
  };
}
