import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Db } from "../src/db";
import {
  normalizeCfAccessTeamDomain,
  verifyCloudflareAccessRequest,
} from "../src/lib/cf-access";
import { buildSignedContractHtmlDocument } from "../src/lib/contracts";
import {
  decryptAppSecret,
  encryptAppSecret,
  encryptScopedSecret,
} from "../src/lib/crypto";
import { readEnv } from "../src/lib/env";
import {
  encryptIcalFeedUrl,
  resolveIcalFeedUrl,
} from "../src/lib/google-calendar";
import {
  computeCompletedPortalExpiry,
  createJobFromPackage,
  isClientPortalExpired,
} from "../src/lib/jobs";
import {
  base32Encode,
  buildOtpAuthUri,
  consumeRecoveryCode,
  createMfaCookieValue,
  generateRecoveryCodes,
  generateTotpCodeForStep,
  generateTotpSecret,
  verifyMfaCookieValue,
  verifyTotpCode,
} from "../src/lib/mfa";
import { generateQrMatrix, renderQrSvg } from "../src/lib/qr";
import {
  checkEdgeRateLimit,
  fetchWithTimeout,
  type RateLimitKvLike,
} from "../src/lib/security";
import {
  resetTurnstileUnconfiguredWarningForTests,
  verifyTurnstileToken,
} from "../src/lib/turnstile";

describe("scoped AES-256-GCM encryption & key rotation", () => {
  const cookieSecret = "c".repeat(40);
  const dedicatedKey = "k".repeat(40);

  it("encrypts with TOKEN_ENCRYPTION_KEY and transparently decrypts legacy cookie-secret ciphertext", async () => {
    const legacyEnc = await encryptScopedSecret(
      "refresh-token-legacy",
      cookieSecret,
      "google-calendar-token",
    );
    const decryptedLegacy = await decryptAppSecret(
      legacyEnc,
      { NEON_AUTH_COOKIE_SECRET: cookieSecret, TOKEN_ENCRYPTION_KEY: dedicatedKey },
      "google-calendar-token",
    );
    assert.equal(decryptedLegacy, "refresh-token-legacy");

    const newEnc = await encryptAppSecret(
      "refresh-token-new",
      { NEON_AUTH_COOKIE_SECRET: cookieSecret, TOKEN_ENCRYPTION_KEY: dedicatedKey },
      "google-calendar-token",
    );
    // Cannot be decrypted with a different scope (domain separation)
    const wrongScope = await decryptAppSecret(
      newEnc,
      { NEON_AUTH_COOKIE_SECRET: cookieSecret, TOKEN_ENCRYPTION_KEY: dedicatedKey },
      "ical-feed-url",
    );
    assert.equal(wrongScope, null);

    const decryptedNew = await decryptAppSecret(
      newEnc,
      { NEON_AUTH_COOKIE_SECRET: cookieSecret, TOKEN_ENCRYPTION_KEY: dedicatedKey },
      "google-calendar-token",
    );
    assert.equal(decryptedNew, "refresh-token-new");
  });

  it("encrypts iCal URLs at rest and falls back cleanly for legacy plaintext entries", async () => {
    const env = {
      NEON_AUTH_COOKIE_SECRET: cookieSecret,
      TOKEN_ENCRYPTION_KEY: dedicatedKey,
    };
    const secretUrl = "https://calendar.google.com/calendar/ical/private-abc/basic.ics";
    const urlEnc = await encryptIcalFeedUrl(secretUrl, env);
    assert.ok(!urlEnc.includes("calendar.google.com"));

    assert.equal(
      await resolveIcalFeedUrl({ id: "1", label: "Work", urlEnc, host: "calendar.google.com" }, env),
      secretUrl,
    );
    assert.equal(
      await resolveIcalFeedUrl({ id: "2", label: "Legacy", url: secretUrl }, env),
      secretUrl,
    );
  });
});

describe("TOTP 2FA, recovery codes, MFA cookies, and offline QR generation", () => {
  it("matches RFC 6238 SHA-1 test vectors and blocks code replay", async () => {
    // RFC 6238 test secret ASCII "12345678901234567890"
    const rfcSecret = base32Encode(new TextEncoder().encode("12345678901234567890"));
    // Time = 59s -> step 1 -> RFC 6238 8-digit 94287082 -> 6-digit 287082
    const codeAt59 = await generateTotpCodeForStep(rfcSecret, 1);
    assert.equal(codeAt59, "287082");

    const ok = await verifyTotpCode({
      secret: rfcSecret,
      code: "287082",
      nowMs: 59_000,
    });
    assert.equal(ok.valid, true);
    if (ok.valid) assert.equal(ok.step, 1);

    // Replay with lastUsedStep = 1 must be rejected!
    const replay = await verifyTotpCode({
      secret: rfcSecret,
      code: "287082",
      nowMs: 59_000,
      lastUsedStep: 1,
    });
    assert.equal(replay.valid, false);
  });

  it("consumes single-use recovery codes and rejects reuse", async () => {
    const { plaintextCodes, hashedCodes } = await generateRecoveryCodes(4);
    assert.equal(plaintextCodes.length, 4);
    assert.equal(hashedCodes.length, 4);

    const first = await consumeRecoveryCode(plaintextCodes[1]!, hashedCodes);
    assert.equal(first.matched, true);
    assert.equal(first.remainingHashes.length, 3);

    const reuse = await consumeRecoveryCode(plaintextCodes[1]!, first.remainingHashes);
    assert.equal(reuse.matched, false);
    assert.equal(reuse.remainingHashes.length, 3);
  });

  it("binds MFA verification cookies to userId, mfaVersion, and active session cookie", async () => {
    const cookieSecret = "s".repeat(40);
    const nowMs = Date.now();
    const val = await createMfaCookieValue({
      userId: "user_123",
      mfaVersion: 2,
      sessionBindingToken: "neon_auth.session_token=abc",
      cookieSecret,
      nowMs,
    });

    assert.equal(
      await verifyMfaCookieValue({
        cookieValue: val,
        expectedUserId: "user_123",
        expectedMfaVersion: 2,
        sessionBindingToken: "neon_auth.session_token=abc",
        cookieSecret,
        nowMs: nowMs + 60_000,
      }),
      true,
    );

    // Different session token (e.g. re-login) must fail
    assert.equal(
      await verifyMfaCookieValue({
        cookieValue: val,
        expectedUserId: "user_123",
        expectedMfaVersion: 2,
        sessionBindingToken: "neon_auth.session_token=xyz",
        cookieSecret,
        nowMs: nowMs + 60_000,
      }),
      false,
    );

    // Bumped mfaVersion (re-enrolled/disabled) must fail
    assert.equal(
      await verifyMfaCookieValue({
        cookieValue: val,
        expectedUserId: "user_123",
        expectedMfaVersion: 3,
        sessionBindingToken: "neon_auth.session_token=abc",
        cookieSecret,
        nowMs: nowMs + 60_000,
      }),
      false,
    );
  });

  it("renders a valid offline SVG QR code for otpauth URIs", () => {
    const secret = generateTotpSecret();
    const uri = buildOtpAuthUri({
      issuer: "Dylan M Howell Photography",
      accountName: "dylan@dylanmhowell.com",
      secret,
    });
    const matrix = generateQrMatrix(uri);
    assert.ok(matrix.length >= 29);
    assert.equal(matrix.length, matrix[0]!.length);
    // Top-left 7x7 finder border check
    assert.equal(matrix[0]![0], true);
    assert.equal(matrix[0]![6], true);
    assert.equal(matrix[1]![1], false);
    assert.equal(matrix[3]![3], true);

    const svg = renderQrSvg(uri);
    assert.ok(svg.startsWith("<svg "));
    assert.ok(svg.includes("shape-rendering=\"crispEdges\""));
    assert.ok(svg.endsWith("</svg>"));
  });
});

describe("public booking client preservation, portal expiration, and contract copies", () => {
  it("does not overwrite an existing client's name or phone when preserveExistingClient is true", async () => {
    let clientUpdated = false;
    const mockDb = {
      query: {
        packages: {
          findFirst: async () => ({
            id: "pkg_1",
            workspaceId: "ws_1",
            name: "Portrait Session",
            priceCents: 45_000,
            paymentSchedule: { mode: "pay_in_full" },
            automations: { questionnaireDaysBefore: 7, finalReminderDaysBeforeDue: 7 },
            contractBody: "Agreement for {{clientName}}",
          }),
        },
        workspaces: {
          findFirst: async () => ({
            id: "ws_1",
            name: "Test Studio",
            timezone: "America/Denver",
            defaultContractBody: "Default contract",
          }),
        },
        clients: {
          findFirst: async () => ({
            id: "client_existing",
            workspaceId: "ws_1",
            name: "Real Existing Client",
            email: "client@example.com",
            phone: "+15551112222",
            secondaryName: null,
            secondaryEmail: null,
          }),
        },
      },
      update: () => {
        clientUpdated = true;
        return { set: () => ({ where: async () => [] }) };
      },
      insert: () => ({ values: async () => [] }),
    } as unknown as Db;

    await createJobFromPackage(mockDb, {
      workspaceId: "ws_1",
      packageId: "pkg_1",
      existingClientId: "client_existing",
      preserveExistingClient: true,
      clientName: "Spoofed Name",
      clientEmail: "client@example.com",
      phone: "+15559998888",
      eventDate: new Date("2027-06-01T18:00:00Z"),
    });

    assert.equal(clientUpdated, false);
  });

  it("auto-expires completed portals at 90 days (or later gallery expiry) and checks expiration", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const defaultExp = computeCompletedPortalExpiry({ galleryExpiresAt: null }, now);
    assert.equal(defaultExp.getTime() - now.getTime(), 90 * 86_400_000);

    const farGallery = new Date("2027-09-01T00:00:00Z");
    const extendedExp = computeCompletedPortalExpiry({ galleryExpiresAt: farGallery }, now);
    assert.equal(extendedExp.getTime(), farGallery.getTime());

    assert.equal(isClientPortalExpired({ clientTokenExpiresAt: null }, now), false);
    assert.equal(
      isClientPortalExpired({ clientTokenExpiresAt: new Date("2026-12-31T23:59:59Z") }, now),
      true,
    );
    assert.equal(
      isClientPortalExpired({ clientTokenExpiresAt: new Date("2027-01-02T00:00:00Z") }, now),
      false,
    );
  });

  it("escapes HTML in generated signed contract copies", () => {
    const html = buildSignedContractHtmlDocument({
      studioName: "Studio <Test>",
      timezone: "America/Denver",
      job: {
        id: "j1",
        title: "Wedding <script>alert(1)</script>",
        clientToken: "tok",
        contractBody: "Terms with <b>tags</b>",
        clientSignedAt: new Date("2027-01-01T12:00:00Z"),
        clientSignatureName: "Jane <img onerror=1>",
        clientSignatureContractHash: "abcdef123456",
        photographerSignedAt: null,
        photographerSignatureName: null,
        client: { name: "Jane", email: "jane@example.com" },
      },
    });
    assert.ok(!html.includes("<script>"));
    assert.ok(!html.includes("<img onerror=1>"));
    assert.ok(html.includes("abcdef123456"));
  });
});

describe("edge KV rate limiting, Turnstile, and Cloudflare Access", () => {
  it("enforces distributed KV rate limits across isolates", async () => {
    const store = new Map<string, string>();
    const kv: RateLimitKvLike = {
      get: async (k) => store.get(k) ?? null,
      put: async (k, v) => {
        store.set(k, v);
      },
    };

    // Simulate another isolate already recording 2 hits in KV
    const r1 = await checkEdgeRateLimit(kv, "test:kv:key1", 2, 60_000);
    const r2 = await checkEdgeRateLimit(kv, "test:kv:key1", 2, 60_000);
    const r3 = await checkEdgeRateLimit(kv, "test:kv:key1", 2, 60_000);
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false);
  });

  it("skips Turnstile when unconfigured and fails closed on missing token when configured", async () => {
    const skipped = await verifyTurnstileToken({}, "");
    assert.equal(skipped.ok, true);
    assert.equal(skipped.skipped, true);

    const missing = await verifyTurnstileToken(
      { TURNSTILE_SITE_KEY: "site_key", TURNSTILE_SECRET_KEY: "secret_key" },
      "",
    );
    assert.equal(missing.ok, false);
  });

  it("validates Cloudflare Access team domains and rejects missing JWT when configured", async () => {
    assert.equal(
      normalizeCfAccessTeamDomain("https://my-studio.cloudflareaccess.com/"),
      "my-studio.cloudflareaccess.com",
    );
    assert.equal(normalizeCfAccessTeamDomain("evil.example.com"), null);

    const req = new Request("https://book.example.com/app");
    const unconfigured = await verifyCloudflareAccessRequest(req, {});
    assert.equal(unconfigured.ok, true);

    const configuredMissingJwt = await verifyCloudflareAccessRequest(req, {
      CF_ACCESS_TEAM_DOMAIN: "my-studio.cloudflareaccess.com",
      CF_ACCESS_AUD: "aud_123",
    });
    assert.equal(configuredMissingJwt.ok, false);
  });

  it("isolates Cloudflare Worker runtime env from process/build-time secrets", () => {
    const prevAud = process.env.CF_ACCESS_AUD;
    const prevTurnstile = process.env.TURNSTILE_SECRET_KEY;
    process.env.CF_ACCESS_AUD = "studio-only-aud";
    process.env.TURNSTILE_SECRET_KEY = "studio-only-turnstile";
    try {
      const workerEnv = readEnv({
        DATABASE_URL: "postgres://demo",
        NEON_AUTH_BASE_URL: "https://demo-auth.example",
        NEON_AUTH_COOKIE_SECRET: "d".repeat(32),
        APP_URL: "https://demo.example",
      });
      assert.equal(workerEnv.CF_ACCESS_AUD, undefined);
      assert.equal(workerEnv.TURNSTILE_SECRET_KEY, undefined);
    } finally {
      if (prevAud === undefined) delete process.env.CF_ACCESS_AUD;
      else process.env.CF_ACCESS_AUD = prevAud;
      if (prevTurnstile === undefined) delete process.env.TURNSTILE_SECRET_KEY;
      else process.env.TURNSTILE_SECRET_KEY = prevTurnstile;
    }
  });

  it("logs a one-time warning when Turnstile is unconfigured in non-dev/production environments", async () => {
    const warnings: string[] = [];
    const origWarn = console.warn;
    const prevNodeEnv = process.env.NODE_ENV;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };

    try {
      resetTurnstileUnconfiguredWarningForTests();
      delete process.env.NODE_ENV;

      // Local dev / test stays silent and fail-open
      const localRes = await verifyTurnstileToken(
        { APP_URL: "http://localhost:4321" },
        "",
      );
      assert.equal(localRes.ok, true);
      assert.equal(localRes.skipped, true);
      assert.equal(warnings.length, 0);

      // Non-dev / production logs once and still fails open
      process.env.NODE_ENV = "production";
      const prodRes1 = await verifyTurnstileToken({}, "");
      const prodRes2 = await verifyTurnstileToken({}, "");
      assert.equal(prodRes1.ok, true);
      assert.equal(prodRes1.skipped, true);
      assert.equal(prodRes2.ok, true);
      assert.equal(prodRes2.skipped, true);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0]!, /TURNSTILE_SITE_KEY/);
    } finally {
      console.warn = origWarn;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      resetTurnstileUnconfiguredWarningForTests();
    }
  });

  it("fetchWithTimeout resolves with an AbortSignal, aborts on timeout, and respects caller signal", async () => {
    let seenSignal: AbortSignal | null | undefined;
    const okFetch = (async (_input: unknown, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const okRes = await fetchWithTimeout("https://example.com/ok", {}, 500, okFetch);
    assert.equal(okRes.status, 200);
    assert.ok(seenSignal instanceof AbortSignal);
    assert.equal(seenSignal.aborted, false);

    const hangingFetch = (async (_input: unknown, init?: RequestInit) => {
      await new Promise<void>((_resolve, reject) => {
        const sig = init?.signal;
        if (sig?.aborted) {
          reject(sig.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        sig?.addEventListener("abort", () => {
          reject(sig.reason ?? new DOMException("Aborted", "AbortError"));
        });
      });
      return new Response("never", { status: 200 });
    }) as unknown as typeof fetch;

    await assert.rejects(
      () => fetchWithTimeout("https://example.com/slow", {}, 25, hangingFetch),
      (err: unknown) => err instanceof Error && err.name === "TimeoutError",
    );

    const caller = new AbortController();
    setTimeout(() => caller.abort(new Error("caller-aborted")), 15);
    await assert.rejects(
      () =>
        fetchWithTimeout(
          "https://example.com/cancelled",
          { signal: caller.signal },
          5_000,
          hangingFetch,
        ),
      /caller-aborted/,
    );
  });
});
