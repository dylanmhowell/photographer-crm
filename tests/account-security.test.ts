import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailOTP } from "better-auth/plugins";
import type { Db } from "../src/db";
import {
  changeAccountPassword,
  describeUserAgent,
  emailRateLimitKey,
  listActiveSessions,
  parseAccountEmail,
  readResetEmail,
  readSessionId,
  rememberResetEmail,
  requestPasswordResetCode,
  resetPasswordWithCode,
  revokeOtherSessions,
  revokeSessionById,
  validateNewPassword,
} from "../src/lib/account-security";
import { getNeonSessionUser, withNeonAuthContext } from "../src/lib/auth";
import type { AppEnv } from "../src/lib/env";
import { isMfaSatisfiedForUser, setMfaVerifiedCookie } from "../src/lib/mfa";

const APP = "https://crm.test";
const AUTH = "https://auth.test";
const EMAIL = "owner@example.com";
const PASSWORD = "original-password";
const NEW_PASSWORD = "replacement-password";
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

const env = {
  DATABASE_URL: "postgres://unused",
  NEON_AUTH_BASE_URL: `${AUTH}/neondb/auth`,
  NEON_AUTH_COOKIE_SECRET: "s".repeat(40),
  APP_URL: APP,
  DEMO_EMAIL: "demo@example.com",
  DEMO_PASSWORD: "demo-password",
} as AppEnv;

const workspace = {
  id: "ws_1",
  name: "Test Studio",
  businessName: null,
  legalName: null,
  photographerName: null,
  contactEmail: null,
  contactPhone: null,
  websiteUrl: null,
  studioAddress: null,
  instagramHandle: null,
  timezone: "UTC",
  brandLogoUrl: null,
  brandAccentColor: null,
  brandBackgroundColor: null,
  brandHeadingFont: null,
  brandBodyFont: null,
};

type Row = Record<string, unknown>;
let store: Record<string, Row[]>;
let auth: ReturnType<typeof makeAuth>;
let lastOtp = "";
let override: ((path: string) => Response | undefined) | null = null;
let events: Row[];
let mfaRow: Row | undefined;
let emails: Row[];

function makeAuth() {
  store = { user: [], session: [], account: [], verification: [] };
  return betterAuth({
    baseURL: AUTH,
    basePath: "/neondb/auth",
    secret: "a".repeat(40),
    database: memoryAdapter(store),
    trustedOrigins: [APP],
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    logger: { disabled: true },
    advanced: { cookiePrefix: "neon-auth", useSecureCookies: true },
    plugins: [
      emailOTP({
        sendVerificationOTP: async ({ otp }) => {
          lastOtp = otp;
        },
      }),
    ],
  });
}

const db = {
  insert: () => ({
    values: async (row: Row) => {
      if (row.type) events.unshift(row);
    },
  }),
  query: {
    userMfa: { findFirst: async () => mfaRow },
    workspaces: { findFirst: async () => workspace },
    securityEvents: { findMany: async () => events },
  },
} as unknown as Db;

/** Minimal browser: cookie jar plus a fake Astro context per request. */
function browser() {
  const jar = new Map<string, string>();
  const ctx = () => {
    const outgoing: string[] = [];
    return {
      url: new URL(`${APP}/app`),
      request: new Request(`${APP}/app`, {
        headers: {
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
          "user-agent": CHROME_MAC,
          "cf-connecting-ip": "203.0.113.7",
        },
      }),
      cookies: {
        get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
        // Astro leaves base64 characters such as "=" and "+" unencoded.
        set: (name: string, value: string, opts?: { maxAge?: number }) => {
          if (opts?.maxAge === 0) jar.delete(name);
          else jar.set(name, value);
          outgoing.push(`${name}=${opts?.maxAge === 0 ? "" : value}; Path=/`);
        },
        delete: (name: string) => jar.delete(name),
        headers: () => outgoing,
      },
    } as never;
  };
  return { jar, ctx };
}
type Browser = ReturnType<typeof browser>;

async function signIn(b: Browser, password = PASSWORD) {
  return withNeonAuthContext(b.ctx(), env, async (a) => {
    const result = await a.signIn.email({ email: EMAIL, password });
    return result.error ? null : readSessionId(a);
  });
}

const realFetch = globalThis.fetch;
const realError = console.error;
let userId = "";

before(() => {
  console.error = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.host === "api.resend.com") {
      emails.push((await req.json()) as Row);
      return Response.json({ id: "email_1" });
    }
    assert.equal(url.origin, AUTH);
    return override?.(url.pathname.replace("/neondb/auth", "")) ?? auth.handler(req);
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});
beforeEach(async () => {
  auth = makeAuth();
  override = null;
  lastOtp = "";
  events = [];
  emails = [];
  mfaRow = undefined;
  const created = await auth.api.signUpEmail({
    body: { email: EMAIL, password: PASSWORD, name: "Owner" },
  });
  userId = created.user.id;
  store.session!.length = 0;
});

describe("account input validation", () => {
  it("validates new passwords and normalizes emails", async () => {
    assert.equal(validateNewPassword("short", "short"), "password_invalid_length");
    assert.equal(validateNewPassword("x".repeat(129), "x".repeat(129)), "password_invalid_length");
    assert.equal(validateNewPassword("long-enough", "different"), "password_mismatch");
    assert.equal(validateNewPassword("long-enough", "long-enough"), null);
    assert.equal(parseAccountEmail("  Owner@Example.com "), EMAIL);
    assert.equal(parseAccountEmail("nope"), null);
    assert.ok(!(await emailRateLimitKey("auth:reset", EMAIL)).includes("owner"));
  });

  it("describes common browsers", () => {
    assert.equal(describeUserAgent(CHROME_MAC), "Chrome on macOS");
    assert.equal(
      describeUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0"),
      "Edge on Windows",
    );
    assert.equal(
      describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Safari/604.1"),
      "Safari on iPhone",
    );
    assert.equal(describeUserAgent(null), "Unknown device");
  });
});

describe("active sessions", () => {
  it("rejects a revoked session immediately after sign-in", async () => {
    const b = browser();
    await signIn(b);
    assert.equal((await getNeonSessionUser(b.ctx(), env))?.id, userId);
    store.session!.length = 0;
    assert.equal(await getNeonSessionUser(b.ctx(), env), null);
  });

  it("lists sessions with recorded devices and without tokens", async () => {
    const a = browser();
    const b = browser();
    const idA = await signIn(a);
    const idB = await signIn(b);
    events.push({ ip: "198.51.100.2", userAgent: CHROME_MAC, metadata: { sessionId: idA } });

    const list = await listActiveSessions(a.ctx(), db, env, userId);
    assert.equal(list.status, "ok");
    if (list.status !== "ok") return;
    assert.deepEqual(
      list.sessions.map((s) => [s.id, s.current, s.recognized, s.ip]),
      [
        [idA, true, true, "198.51.100.2"],
        [idB, false, false, null],
      ],
    );
    const json = JSON.stringify(list);
    for (const s of store.session!) assert.ok(!json.includes(String(s.token)));
  });

  it("revokes one other session or all others", async () => {
    const [a, b, c] = [browser(), browser(), browser()];
    const actor = { userId, workspaceId: workspace.id };
    const idA = (await signIn(a))!;
    const idB = (await signIn(b))!;
    await signIn(c);

    assert.equal(await revokeSessionById(a.ctx(), db, env, actor, idA), "session_not_found");
    assert.equal(await revokeSessionById(a.ctx(), db, env, actor, "missing"), "session_not_found");
    assert.equal(await revokeSessionById(a.ctx(), db, env, actor, idB), null);
    assert.equal(await getNeonSessionUser(b.ctx(), env), null);

    assert.equal(await revokeOtherSessions(a.ctx(), db, env, actor), null);
    assert.equal(await getNeonSessionUser(c.ctx(), env), null);
    assert.ok(await getNeonSessionUser(a.ctx(), env));
    assert.deepEqual(events.map((e) => e.type), ["other_sessions_revoked", "session_revoked"]);
  });

  it("asks for re-authentication on stale sessions but still allows bulk sign-out", async () => {
    const [a, b] = [browser(), browser()];
    const actor = { userId, workspaceId: workspace.id };
    await signIn(a);
    await signIn(b);
    store.session![0]!.createdAt = new Date(Date.now() - 3 * 86_400_000);

    assert.deepEqual(await listActiveSessions(a.ctx(), db, env, userId), { status: "stale" });
    assert.equal(await revokeSessionById(a.ctx(), db, env, actor, "x"), "sessions_reauth_required");
    assert.equal(await revokeOtherSessions(a.ctx(), db, env, actor), null);
    assert.equal(store.session!.length, 1);

    override = (p) => (p === "/list-sessions" ? Response.json({}, { status: 500 }) : undefined);
    assert.deepEqual(await listActiveSessions(a.ctx(), db, env, userId), { status: "unavailable" });
  });
});

describe("password change", () => {
  const change = (b: Browser, currentPassword: string, newPassword = NEW_PASSWORD) =>
    changeAccountPassword(b.ctx(), db, { ...env, RESEND_API_KEY: "re_test" }, {
      user: { id: userId, email: EMAIL },
      workspace,
      currentPassword,
      newPassword,
    });

  it("changes the password, ends other sessions, and keeps 2FA verified", async () => {
    const [a, b] = [browser(), browser()];
    const before = await signIn(a);
    await signIn(b);
    mfaRow = { enabledAt: new Date(), mfaVersion: 2 };
    await setMfaVerifiedCookie(a.ctx(), env, { userId, mfaVersion: 2 });

    assert.deepEqual(await change(a, PASSWORD), { ok: true, signedIn: true });
    assert.equal(await getNeonSessionUser(b.ctx(), env), null);
    assert.equal((await isMfaSatisfiedForUser(a.ctx(), db, env, userId)).verified, true);

    const after = await withNeonAuthContext(a.ctx(), env, readSessionId);
    assert.notEqual(after, before);
    assert.equal(events[0]!.type, "password_changed");
    assert.deepEqual(events[0]!.metadata, { sessionId: after });
    assert.deepEqual(emails[0]!.to, [EMAIL]);
    assert.ok(await signIn(browser(), NEW_PASSWORD));
  });

  it("rejects a wrong or reused current password", async () => {
    const a = browser();
    await signIn(a);
    assert.deepEqual(await change(a, "wrong-password"), {
      ok: false,
      error: "password_current_incorrect",
    });
    assert.equal(events[0]!.type, "password_change_failed");
    assert.deepEqual(await change(a, PASSWORD, PASSWORD), { ok: false, error: "password_unchanged" });
    store.session!.length = 0;
    assert.deepEqual(await change(a, PASSWORD), { ok: false, error: "signed_out" });
    assert.equal(emails.length, 0);
  });
});

describe("password reset", () => {
  const reset = (b: Browser, code: string, email = EMAIL) =>
    resetPasswordWithCode(b.ctx(), db, { ...env, RESEND_API_KEY: "re_test" }, {
      email,
      code,
      newPassword: NEW_PASSWORD,
    });

  it("resets with an emailed code and ends every session", async () => {
    const [a, b] = [browser(), browser()];
    await signIn(a);
    await signIn(b);
    assert.equal(await requestPasswordResetCode(b.ctx(), env, EMAIL), null);
    rememberResetEmail(b.ctx(), EMAIL);
    assert.equal(readResetEmail(b.ctx()), EMAIL);

    const wrong = lastOtp === "000000" ? "111111" : "000000";
    assert.equal(await reset(b, wrong), "reset_code_invalid");
    assert.equal(await reset(b, lastOtp), null);

    assert.equal(store.session!.length, 0);
    assert.equal(b.jar.size, 0);
    assert.equal(events[0]!.type, "password_reset");
    assert.equal(events[0]!.userId, userId);
    assert.equal(emails.length, 1);
    assert.ok(await signIn(browser(), NEW_PASSWORD));
  });

  it("locks the code after repeated failures", async () => {
    const b = browser();
    await requestPasswordResetCode(b.ctx(), env, EMAIL);
    const wrong = lastOtp === "000000" ? "111111" : "000000";
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await reset(b, wrong));
    assert.equal(results.at(-1), "reset_code_locked");
  });

  it("treats unknown emails like known ones and blocks the demo account", async () => {
    const b = browser();
    assert.equal(await requestPasswordResetCode(b.ctx(), env, "nobody@example.com"), null);
    assert.equal(lastOtp, "");
    assert.equal(await reset(b, "123456", "nobody@example.com"), "reset_code_invalid");
    assert.equal(await requestPasswordResetCode(b.ctx(), env, "demo@example.com"), "account_demo_blocked");
    assert.equal(await reset(b, "123456", "demo@example.com"), "account_demo_blocked");
    override = () => Response.json({}, { status: 502 });
    assert.equal(await requestPasswordResetCode(b.ctx(), env, EMAIL), "reset_unavailable");
  });
});
