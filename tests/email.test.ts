import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Db } from "../src/db";
import { resolveEmailReplyTo, sendEmail } from "../src/lib/email";
import type { AppEnv } from "../src/lib/env";

const baseEnv: AppEnv = {
  DATABASE_URL: "postgres://example",
  NEON_AUTH_BASE_URL: "https://auth.example",
  NEON_AUTH_COOKIE_SECRET: "a".repeat(32),
  APP_URL: "https://crm.example",
  RESEND_API_KEY: "re_test_key",
  EMAIL_FROM: "Test Studio <booking@mail.example.com>",
};

function createStubDb() {
  return {
    insert() {
      return {
        values() {
          return Promise.resolve();
        },
      };
    },
  } as unknown as Db;
}

describe("resolveEmailReplyTo", () => {
  it("prefers explicit replyTo over fallback", () => {
    assert.equal(
      resolveEmailReplyTo("studio@example.com", "fallback@example.com"),
      "studio@example.com",
    );
  });

  it("falls back to EMAIL_REPLY_TO when explicit replyTo is empty", () => {
    assert.equal(
      resolveEmailReplyTo("   ", "fallback@example.com"),
      "fallback@example.com",
    );
    assert.equal(
      resolveEmailReplyTo(null, "fallback@example.com"),
      "fallback@example.com",
    );
  });

  it("rejects header-injection characters and invalid addresses", () => {
    assert.equal(
      resolveEmailReplyTo("bad@example.com\r\nBcc: evil@example.com", "fallback@example.com"),
      "fallback@example.com",
    );
    assert.equal(resolveEmailReplyTo("not-an-email", null), undefined);
  });
});

describe("sendEmail reply_to payload", () => {
  it("includes reply_to from explicit replyTo or EMAIL_REPLY_TO fallback", async () => {
    const capturedBodies: Record<string, unknown>[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: "re_msg_123" }), { status: 200 });
    }) as typeof fetch;

    try {
      await sendEmail(createStubDb(), { ...baseEnv, EMAIL_REPLY_TO: "fallback@example.com" }, {
        workspaceId: "ws_1",
        kind: "proposal",
        to: "client@example.com",
        replyTo: "studio@example.com",
        subject: "Proposal",
        html: "<p>Hello</p>",
      });

      await sendEmail(createStubDb(), { ...baseEnv, EMAIL_REPLY_TO: "fallback@example.com" }, {
        workspaceId: "ws_1",
        kind: "proposal",
        to: "client@example.com",
        replyTo: null,
        subject: "Proposal",
        html: "<p>Hello</p>",
      });

      await sendEmail(createStubDb(), baseEnv, {
        workspaceId: "ws_1",
        kind: "proposal",
        to: "client@example.com",
        subject: "Proposal",
        html: "<p>Hello</p>",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(capturedBodies[0]?.reply_to, "studio@example.com");
    assert.equal(capturedBodies[1]?.reply_to, "fallback@example.com");
    assert.equal("reply_to" in (capturedBodies[2] ?? {}), false);
  });
});
