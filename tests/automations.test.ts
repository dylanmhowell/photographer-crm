import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Db } from "../src/db";
import { runDailyAutomations } from "../src/lib/automations";
import type { AppEnv } from "../src/lib/env";

const baseEnv = {
  DATABASE_URL: "postgres://example",
  NEON_AUTH_BASE_URL: "https://auth.example",
  NEON_AUTH_COOKIE_SECRET: "a".repeat(32),
  APP_URL: "https://crm.example",
} as AppEnv;

function makeTemplate(overrides: Record<string, unknown> = {}) {
  return {
    id: "tpl_1",
    workspaceId: "ws_1",
    systemKey: "final_payment_reminder:email",
    name: "Final payment reminder (Email)",
    channel: "email",
    trigger: "final_payment_reminder",
    offsetDays: null,
    subject: "Reminder: final payment due soon",
    body: "Please pay {{paymentAmount}}",
    ctaLabel: "Pay",
    enabled: true,
    isSystem: true,
    createdAt: new Date("2025-01-01T00:00:00Z"),
    updatedAt: new Date("2025-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("runDailyAutomations", () => {
  it("never sends final payment reminders for unbooked proposals or refunded payments", async () => {
    const today = new Date();
    const dueSoon = new Date(today.getTime() + 2 * 86_400_000);
    const eventSoon = new Date(today.getTime() + 10 * 86_400_000);

    const mockDb = {
      query: {
        jobs: {
          findMany: async () => [
            {
              id: "job_proposal",
              workspaceId: "ws_1",
              title: "Unbooked Proposal",
              status: "proposal",
              eventDate: eventSoon,
              packageTotalCents: 450_000,
              clientToken: "tok_1",
              automations: { questionnaireDaysBefore: 60, finalReminderDaysBeforeDue: 7 },
              questionnaireSentAt: null,
              questionnaireCompletedAt: null,
              finalReminderSentAt: null,
              client: { id: "c1", name: "Alex", email: "alex@example.com", phone: null },
              workspace: { id: "ws_1", name: "Studio", businessName: "Studio", timezone: "America/Denver" },
              package: { id: "p1", name: "Wedding" },
              payments: [
                { id: "pay1", kind: "final", status: "pending", amountCents: 300_000, dueAt: dueSoon },
              ],
            },
            {
              id: "job_refunded",
              workspaceId: "ws_1",
              title: "Booked Refunded",
              status: "booked",
              eventDate: eventSoon,
              packageTotalCents: 450_000,
              clientToken: "tok_2",
              automations: { questionnaireDaysBefore: null, finalReminderDaysBeforeDue: 7 },
              questionnaireSentAt: null,
              questionnaireCompletedAt: null,
              finalReminderSentAt: null,
              client: { id: "c2", name: "Sam", email: "sam@example.com", phone: null },
              workspace: { id: "ws_1", name: "Studio", businessName: "Studio", timezone: "America/Denver" },
              package: { id: "p1", name: "Wedding" },
              payments: [
                { id: "pay2", kind: "final", status: "refunded", amountCents: 300_000, dueAt: dueSoon },
              ],
            },
          ],
        },
        messageTemplates: {
          findMany: async () => [makeTemplate()],
        },
      },
      insert: () => ({
        values: () => ({ onConflictDoNothing: async () => {} }),
      }),
      select: () => ({ from: () => ({ where: async () => [] }) }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    } as unknown as Db;

    const result = await runDailyAutomations(mockDb, baseEnv);
    assert.equal(result.reminders, 0);
  });

  it("isolates email failures so remaining jobs still receive reminders", async () => {
    const today = new Date();
    const dueSoon = new Date(today.getTime() + 2 * 86_400_000);
    const eventSoon = new Date(today.getTime() + 10 * 86_400_000);
    const originalFetch = globalThis.fetch;

    let attempts = 0;
    globalThis.fetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("Resend error", { status: 500 });
      }
      return new Response(JSON.stringify({ id: "email_ok" }), { status: 200 });
    }) as typeof fetch;

    try {
      const mockDb = {
        query: {
          jobs: {
            findMany: async () => [
              {
                id: "job_fail",
                workspaceId: "ws_1",
                title: "First Job",
                status: "booked",
                eventDate: eventSoon,
                packageTotalCents: 450_000,
                clientToken: "tok_1",
                automations: { questionnaireDaysBefore: null, finalReminderDaysBeforeDue: 7 },
                questionnaireSentAt: null,
                questionnaireCompletedAt: null,
                finalReminderSentAt: null,
                client: { id: "c1", name: "First", email: "first@example.com", phone: null },
                workspace: { id: "ws_1", name: "Studio", businessName: "Studio", timezone: "America/Denver" },
                package: { id: "p1", name: "Wedding" },
                payments: [
                  { id: "pay1", kind: "final", status: "pending", amountCents: 300_000, dueAt: dueSoon },
                ],
              },
              {
                id: "job_ok",
                workspaceId: "ws_1",
                title: "Second Job",
                status: "booked",
                eventDate: eventSoon,
                packageTotalCents: 450_000,
                clientToken: "tok_2",
                automations: { questionnaireDaysBefore: null, finalReminderDaysBeforeDue: 7 },
                questionnaireSentAt: null,
                questionnaireCompletedAt: null,
                finalReminderSentAt: null,
                client: { id: "c2", name: "Second", email: "second@example.com", phone: null },
                workspace: { id: "ws_1", name: "Studio", businessName: "Studio", timezone: "America/Denver" },
                package: { id: "p1", name: "Wedding" },
                payments: [
                  { id: "pay2", kind: "final", status: "pending", amountCents: 300_000, dueAt: dueSoon },
                ],
              },
            ],
          },
          messageTemplates: {
            findMany: async () => [
              makeTemplate(),
              makeTemplate({ systemKey: "questionnaire:email", trigger: "questionnaire" }),
              makeTemplate({ systemKey: "questionnaire:sms", channel: "sms", trigger: "questionnaire" }),
              makeTemplate({ systemKey: "final_payment_reminder:sms", channel: "sms" }),
              makeTemplate({ systemKey: "gallery_ready:email", trigger: "gallery_ready" }),
              makeTemplate({ systemKey: "gallery_ready:sms", channel: "sms", trigger: "gallery_ready" }),
              makeTemplate({ systemKey: "inquiry_reply:email", trigger: "inquiry_reply" }),
              makeTemplate({ systemKey: "inquiry_reply:sms", channel: "sms", trigger: "inquiry_reply" }),
            ],
          },
        },
        insert: () => ({
          values: () => ({ onConflictDoNothing: async () => {} }),
        }),
        select: () => ({ from: () => ({ where: async () => [] }) }),
        update: () => ({ set: () => ({ where: async () => {} }) }),
      } as unknown as Db;

      const result = await runDailyAutomations(mockDb, {
        ...baseEnv,
        RESEND_API_KEY: "re_test_123",
      });
      assert.equal(attempts, 2);
      assert.equal(result.reminders, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
