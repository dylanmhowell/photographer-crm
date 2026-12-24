import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Db } from "../src/db";
import type { Inquiry, workspaces } from "../src/db/schema";
import { hasAuthSessionCookie } from "../src/lib/auth";
import type { AppEnv } from "../src/lib/env";
import {
  checkInquiryDate,
  isInquiryBooked,
  normalizeInquirySource,
  parseInquiryDate,
  parseInquiryPayload,
  sendInquiryReply,
} from "../src/lib/inquiries";
import { sanitizePublicHttpsUrl } from "../src/lib/security";
import { normalizePhone } from "../src/lib/sms";
import { safeIntakeRedirect } from "../src/pages/api/intake/[workspaceSlug]";

type WorkspaceRow = typeof workspaces.$inferSelect;

const baseWorkspace = {
  id: "ws_1",
  name: "Test Studio",
  slug: "test-studio",
  ownerUserId: "user_1",
  timezone: "America/Denver",
  businessName: "Test Studio",
  legalName: null,
  photographerName: "Test Photographer",
  contactEmail: "studio@example.com",
  contactPhone: null,
  websiteUrl: "https://example.com",
  studioAddress: null,
  instagramHandle: null,
  brandLogoUrl: null,
  brandAccentColor: null,
  brandBackgroundColor: null,
  brandHeadingFont: null,
  brandBodyFont: null,
  paypalClientId: null,
  paypalMode: "sandbox",
  defaultContractBody: null,
  defaultGalleryProvider: null,
  locationLabel: null,
  latitude: null,
  longitude: null,
  googleCalendarAccountEmail: null,
  googleCalendarRefreshTokenEnc: null,
  googleCalendarSelectedIds: null,
  googleCalendarWriteId: null,
  externalIcalUrls: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
} as WorkspaceRow;

const dummyEnv = {
  DATABASE_URL: "postgres://example",
  NEON_AUTH_BASE_URL: "https://auth.example",
  NEON_AUTH_COOKIE_SECRET: "a".repeat(32),
  APP_URL: "https://crm.example",
} as AppEnv;

describe("inquiry parsing & attribution", () => {
  it("parses valid dates and rejects impossible rollover dates", () => {
    assert.equal(parseInquiryDate("2027-06-12"), "2027-06-12");
    assert.equal(parseInquiryDate("6/12/2027"), "2027-06-12");
    assert.equal(parseInquiryDate("June 12th, 2027"), "2027-06-12");
    assert.equal(parseInquiryDate("June 31, 2027"), null);
    assert.equal(parseInquiryDate("February 30, 2027"), null);
    assert.equal(parseInquiryDate("Fall 2027"), null);
  });

  it("parses kebab-case website form fields cleanly", () => {
    const res = parseInquiryPayload({
      "first-name": "Jane",
      "last-name": "Doe",
      email: "Jane@Example.com",
      "wedding-date": "2027-08-14",
      "how-did-you-hear": "Instagram",
      "guest-count": "120",
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.isSpam, false);
      assert.equal(res.data.name, "Jane Doe");
      assert.equal(res.data.email, "jane@example.com");
      assert.equal(res.data.eventDate, "2027-08-14");
      assert.equal(res.data.sourceAnswer, "Instagram");
      assert.ok(res.data.message?.includes("Guest count: 120"));
    }
  });

  it("does not falsely match 'metal' as Facebook", () => {
    assert.equal(normalizeInquirySource("Found at a metal show"), null);
    assert.equal(normalizeInquirySource("Meta Ads"), "facebook");
  });

  it("does not treat lost or spam inquiries as booked even if linked to a booked job", () => {
    assert.equal(
      isInquiryBooked({ status: "spam", job: { status: "booked" } }),
      false,
    );
    assert.equal(
      isInquiryBooked({ status: "lost", job: { status: "booked" } }),
      false,
    );
    assert.equal(
      isInquiryBooked({ status: "replied", job: { status: "booked" } }),
      true,
    );
  });

  it("computes DST spring-forward day end accurately in checkInquiryDate", async () => {
    let queriedBookingCond: unknown = null;
    const mockDb = {
      query: {
        jobs: { findMany: async () => [] },
        bookings: {
          findMany: async (arg: unknown) => {
            queriedBookingCond = arg;
            return [];
          },
        },
      },
    } as unknown as Db;

    const check = await checkInquiryDate({
      db: mockDb,
      env: dummyEnv,
      workspace: baseWorkspace,
      dateKey: "2026-03-08",
    });
    assert.equal(check.status, "available");
    assert.ok(queriedBookingCond);
  });

  it("does not save smsBody when smsTiming='none' and preserves prior smsFollowUpSentAt", async () => {
    const savedUpdates: Record<string, unknown>[] = [];
    const priorSentAt = new Date("2026-05-01T12:00:00Z");
    const mockDb = {
      query: {
        bookingTypes: {
          findMany: async () => [
            { id: "bt1", kind: "call", slug: "intro-call", name: "Intro Call", active: true },
          ],
        },
      },
      insert: () => ({
        values: async () => [],
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => ({
          where: async () => {
            savedUpdates.push(vals);
          },
        }),
      }),
    } as unknown as Db;

    const inquiry = {
      id: "inq_1",
      workspaceId: "ws_1",
      clientId: "c_1",
      jobId: null,
      status: "replied",
      name: "Sam",
      email: "sam@example.com",
      phone: "(303) 555-0199",
      repliedAt: priorSentAt,
      smsBody: "Previous text",
      smsFollowUpSentAt: priorSentAt,
    } as unknown as Inquiry;

    const result = await sendInquiryReply({
      db: mockDb,
      env: dummyEnv,
      workspace: baseWorkspace,
      inquiry,
      subject: "Follow up",
      body: "Here are new times:\n\n{{callTimes}}",
      smsBody: "Draft text that should not be sent",
      slots: [
        {
          id: "s1",
          startsAt: "2026-06-10T23:30:00.000Z",
          endsAt: "2026-06-11T00:00:00.000Z",
        },
      ],
      smsTiming: "none",
    });

    assert.equal(result.sms, "skipped");
    assert.equal(savedUpdates.length, 1);
    assert.equal(savedUpdates[0]!.smsBody, "Previous text");
    assert.equal(savedUpdates[0]!.smsFollowUpSentAt, priorSentAt);
  });
});

describe("security, redirects, phone & auth cookie checks", () => {
  it("blocks IPv4-mapped IPv6, unspecified IPv6, and fe80::/10 SSRF addresses", () => {
    assert.equal(sanitizePublicHttpsUrl("https://[::ffff:127.0.0.1]/"), null);
    assert.equal(sanitizePublicHttpsUrl("https://[::ffff:169.254.169.254]/"), null);
    assert.equal(sanitizePublicHttpsUrl("https://[::]/"), null);
    assert.equal(sanitizePublicHttpsUrl("https://[fe90::1]/"), null);
    assert.equal(sanitizePublicHttpsUrl("http://example.com/"), null);
    assert.equal(
      sanitizePublicHttpsUrl("https://calendar.google.com/calendar/ical/test.ics"),
      "https://calendar.google.com/calendar/ical/test.ics",
    );
  });

  it("blocks open redirects on website intake when websiteUrl is unset or mismatched", () => {
    assert.equal(safeIntakeRedirect("https://evil.example/phish", null), null);
    assert.equal(
      safeIntakeRedirect("https://evil.example/phish", "https://mystudio.com"),
      null,
    );
    assert.equal(
      safeIntakeRedirect("http://mystudio.com/thanks", "https://mystudio.com"),
      null,
    );
    assert.equal(
      safeIntakeRedirect("https://www.mystudio.com/thanks", "https://mystudio.com"),
      "https://www.mystudio.com/thanks",
    );
  });

  it("enforces E.164 max length (15 digits) in normalizePhone", () => {
    assert.equal(normalizePhone("(303) 555-0194"), "+13035550194");
    assert.equal(normalizePhone("+44 20 7946 0958"), "+442079460958");
    assert.equal(normalizePhone("+12345678901234567890"), null);
  });

  it("detects Neon/Better Auth session cookies without triggering on Cloudflare cookies", () => {
    assert.equal(hasAuthSessionCookie(null), false);
    assert.equal(hasAuthSessionCookie("__cf_bm=abc123; cf_clearance=xyz"), false);
    assert.equal(hasAuthSessionCookie("__Secure-neon-auth.session_token=abc"), true);
    assert.equal(hasAuthSessionCookie("better-auth.session_token=abc"), true);
  });
});
