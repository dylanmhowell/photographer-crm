import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Db } from "../src/db";
import type { BookingType, workspaces } from "../src/db/schema";
import { parseBookingTypeFormData } from "../src/lib/booking-type-form";
import type { AppEnv } from "../src/lib/env";
import { buildIcsInvite, parseIcsBusyIntervals } from "../src/lib/ical";
import {
  checkSlotsAvailability,
  computeAvailability,
  DEFAULT_CALL_WEEKLY_SCHEDULE,
  isSlotAvailable,
} from "../src/lib/scheduling";
import {
  computeSunsetUtc,
  utcToZonedParts,
  zonedWallTimeToUtc,
} from "../src/lib/solar";

type WorkspaceRow = typeof workspaces.$inferSelect;

function makeWorkspace(overrides: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return {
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
    locationLabel: "Denver, CO",
    latitude: 39.7392,
    longitude: -104.9903,
    googleCalendarAccountEmail: null,
    googleCalendarRefreshTokenEnc: null,
    googleCalendarSelectedIds: null,
    googleCalendarWriteId: null,
    externalIcalUrls: null,
    taxLabel: "Sales tax",
    defaultServiceTaxRateMilliPct: 0,
    defaultItemTaxRateMilliPct: 0,
    taxPresets: [],
    taxReportPeriod: "quarterly",
    taxReportBasis: "event_date",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function makeBookingType(overrides: Partial<BookingType> = {}): BookingType {
  return {
    id: "bt_1",
    workspaceId: "ws_1",
    name: "Intro Phone Call",
    slug: "intro-call",
    kind: "call",
    description: null,
    durationMinutes: 30,
    slotIntervalMinutes: 30,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 15,
    minNoticeHours: 0,
    maxAdvanceDays: 30,
    scheduleMode: "fixed",
    sunsetOffsetStartMinutes: 90,
    sunsetOffsetEndMinutes: 0,
    sunsetRoundMinutes: 15,
    weeklySchedule: DEFAULT_CALL_WEEKLY_SCHEDULE,
    packageId: null,
    locationText: null,
    active: true,
    sortOrder: 0,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

const dummyEnv = {
  DATABASE_URL: "postgres://example",
  NEON_AUTH_BASE_URL: "https://auth.example",
  NEON_AUTH_COOKIE_SECRET: "a".repeat(32),
  APP_URL: "https://crm.example",
} as AppEnv;

describe("parseBookingTypeFormData", () => {
  function baseFormData(): FormData {
    const fd = new FormData();
    fd.set("name", "Intro Call");
    fd.set("slug", "intro-call");
    fd.set("kind", "call");
    fd.set("description", "");
    fd.set("durationMinutes", "30");
    fd.set("slotIntervalMinutes", "30");
    fd.set("bufferBeforeMinutes", "0");
    fd.set("bufferAfterMinutes", "15");
    fd.set("minNoticeHours", "12");
    fd.set("maxAdvanceDays", "60");
    fd.set("scheduleMode", "fixed");
    fd.set("sunsetOffsetStartMinutes", "90");
    fd.set("sunsetOffsetEndMinutes", "0");
    fd.set("sunsetRoundMinutes", "15");
    fd.set("packageId", "");
    fd.set("locationText", "");
    for (const d of ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]) {
      fd.set(`day_${d}_mode`, "unavailable");
    }
    return fd;
  }

  it("treats omitted checkbox as active=false", () => {
    const parsed = parseBookingTypeFormData(baseFormData());
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.data.active, false);
    }
  });

  it("treats checked checkbox ('on') as active=true", () => {
    const fd = baseFormData();
    fd.set("active", "on");
    const parsed = parseBookingTypeFormData(fd);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.data.active, true);
    }
  });
});

describe("scheduling availability & conflict checks", () => {
  it("respects existing booking bufferAfter so computeAvailability and isSlotAvailable agree", async () => {
    const workspace = makeWorkspace();
    const bookingType = makeBookingType({
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 15,
    });
    const existingStart = zonedWallTimeToUtc(2026, 6, 8, 17, 30, "America/Denver");
    const existingEnd = zonedWallTimeToUtc(2026, 6, 8, 18, 0, "America/Denver");

    const mockDb = {
      query: {
        bookings: {
          findMany: async () => [
            { id: "b1", startsAt: existingStart, endsAt: existingEnd },
          ],
        },
        jobs: { findMany: async () => [] },
      },
    } as unknown as Db;

    const avail = await computeAvailability({
      db: mockDb,
      env: dummyEnv,
      workspace,
      bookingType,
      startDateKey: "2026-06-08",
      days: 1,
      now: new Date("2026-06-01T12:00:00Z"),
    });

    const labels = avail.days[0]!.slots.map((s) => s.startLabel);
    assert.ok(!labels.includes("6:00 PM"), `6:00 PM violates 15m bufferAfter: ${labels}`);
    assert.ok(labels.includes("6:30 PM"), `6:30 PM should be available: ${labels}`);

    // Every offered slot must also pass isSlotAvailable
    for (const slot of avail.days[0]!.slots) {
      const ok = await isSlotAvailable({
        db: mockDb,
        env: dummyEnv,
        workspace,
        startsAt: new Date(slot.startsAtIso),
        endsAt: new Date(slot.endsAtIso),
        bookingKind: bookingType.kind,
        bufferBeforeMinutes: bookingType.bufferBeforeMinutes,
        bufferAfterMinutes: bookingType.bufferAfterMinutes,
      });
      assert.equal(ok, true, `Offered slot ${slot.startLabel} was rejected by isSlotAvailable`);
    }
  });

  it("allows exact back-to-back bookings when buffers are 0", async () => {
    const workspace = makeWorkspace();
    const existingStart = zonedWallTimeToUtc(2026, 6, 8, 17, 30, "America/Denver");
    const existingEnd = zonedWallTimeToUtc(2026, 6, 8, 18, 0, "America/Denver");
    const nextStart = existingEnd;
    const nextEnd = zonedWallTimeToUtc(2026, 6, 8, 18, 30, "America/Denver");

    const mockDb = {
      query: {
        bookings: {
          findMany: async () => [
            { id: "b1", startsAt: existingStart, endsAt: existingEnd },
          ],
        },
        jobs: { findMany: async () => [] },
      },
    } as unknown as Db;

    const ok = await isSlotAvailable({
      db: mockDb,
      env: dummyEnv,
      workspace,
      startsAt: nextStart,
      endsAt: nextEnd,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
    });
    assert.equal(ok, true);
  });

  it("blocks slots that overlap a booked CRM job in batch checkSlotsAvailability", async () => {
    const workspace = makeWorkspace();
    const jobStart = zonedWallTimeToUtc(2026, 6, 8, 18, 0, "America/Denver");
    const mockDb = {
      query: {
        bookings: { findMany: async () => [] },
        jobs: { findMany: async () => [{ id: "j1", eventDate: jobStart }] },
      },
    } as unknown as Db;

    const statusMap = await checkSlotsAvailability({
      db: mockDb,
      env: dummyEnv,
      workspace,
      bookingKind: "call",
      slots: [
        {
          id: "overlap",
          startsAt: zonedWallTimeToUtc(2026, 6, 8, 18, 30, "America/Denver"),
          endsAt: zonedWallTimeToUtc(2026, 6, 8, 19, 0, "America/Denver"),
        },
        {
          id: "clear",
          startsAt: zonedWallTimeToUtc(2026, 6, 8, 15, 0, "America/Denver"),
          endsAt: zonedWallTimeToUtc(2026, 6, 8, 15, 30, "America/Denver"),
        },
      ],
    });
    assert.equal(statusMap.get("overlap"), false);
    assert.equal(statusMap.get("clear"), true);
  });

  it("does not offer by_request days past maxAdvanceDays", async () => {
    const workspace = makeWorkspace();
    const bookingType = makeBookingType({ maxAdvanceDays: 5 });
    const mockDb = {
      query: {
        bookings: { findMany: async () => [] },
        jobs: { findMany: async () => [] },
      },
    } as unknown as Db;

    // 2026-06-01 is Monday; Saturday 2026-06-06 is +5d, Sunday 2026-06-07 is +6d (beyond maxAdvanceDays=5)
    const avail = await computeAvailability({
      db: mockDb,
      env: dummyEnv,
      workspace,
      bookingType,
      startDateKey: "2026-06-01",
      days: 8,
      now: zonedWallTimeToUtc(2026, 6, 1, 12, 0, "America/Denver"),
    });

    const sundayBeyond = avail.days.find((d) => d.dateKey === "2026-06-07");
    if (sundayBeyond) {
      assert.equal(sundayBeyond.mode, "unavailable");
    }
  });
});

describe("iCal RRULE parsing & invite generation", () => {
  it("expands WEEKLY BYDAY in local timezone for US evening events crossing UTC midnight", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART;TZID=America/Denver:20260602T190000",
      "DTEND;TZID=America/Denver:20260602T200000",
      "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=3",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const busy = parseIcsBusyIntervals(
      ics,
      new Date("2026-06-01T00:00:00Z"),
      new Date("2026-06-30T00:00:00Z"),
      "America/Denver",
    );
    const localDays = busy.map((b) => {
      const p = utcToZonedParts(b.start, "America/Denver");
      return `${p.dateKey} (${p.dayKey}) ${p.hour}:${String(p.minute).padStart(2, "0")}`;
    });
    assert.deepEqual(localDays, [
      "2026-06-02 (tue) 19:00",
      "2026-06-09 (tue) 19:00",
      "2026-06-16 (tue) 19:00",
    ]);
  });

  it("preserves local wall-clock time across DST spring-forward and respects EXDATE", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART;TZID=America/Denver:20260303T173000",
      "DTEND;TZID=America/Denver:20260303T183000",
      "RRULE:FREQ=WEEKLY;COUNT=3",
      "EXDATE;TZID=America/Denver:20260310T173000",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const busy = parseIcsBusyIntervals(
      ics,
      new Date("2026-03-01T00:00:00Z"),
      new Date("2026-03-25T00:00:00Z"),
      "America/Denver",
    );
    const localTimes = busy.map((b) => {
      const p = utcToZonedParts(b.start, "America/Denver");
      return `${p.dateKey} ${p.hour}:${String(p.minute).padStart(2, "0")}`;
    });
    assert.deepEqual(localTimes, ["2026-03-03 17:30", "2026-03-17 17:30"]);
  });

  it("fast-forwards multi-year DAILY rules without hitting historical iteration cap", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART:20180101T150000Z",
      "DTEND:20180101T160000Z",
      "RRULE:FREQ=DAILY",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const busy = parseIcsBusyIntervals(
      ics,
      new Date("2026-06-01T00:00:00Z"),
      new Date("2026-06-03T00:00:00Z"),
      "UTC",
    );
    assert.equal(busy.length, 2);
  });

  it("handles date-only UNTIL inclusively through end of day", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART:20260601T150000Z",
      "DTEND:20260601T160000Z",
      "RRULE:FREQ=DAILY;UNTIL=20260602",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const busy = parseIcsBusyIntervals(
      ics,
      new Date("2026-06-01T00:00:00Z"),
      new Date("2026-06-05T00:00:00Z"),
      "UTC",
    );
    assert.deepEqual(
      busy.map((b) => b.start.toISOString().slice(0, 10)),
      ["2026-06-01", "2026-06-02"],
    );
  });

  it("skips nonexistent month-end days instead of rolling Jan 31 into Mar 3", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART:20260131T150000Z",
      "DTEND:20260131T160000Z",
      "RRULE:FREQ=MONTHLY;COUNT=2",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const busy = parseIcsBusyIntervals(
      ics,
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-05-01T00:00:00Z"),
      "UTC",
    );
    assert.deepEqual(
      busy.map((b) => b.start.toISOString().slice(0, 10)),
      ["2026-01-31", "2026-03-31"],
    );
  });

  it("supports MONTHLY BYDAY ordinals like 2TU and -1FR", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART:20260113T170000Z",
      "DTEND:20260113T180000Z",
      "RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=2",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const busy = parseIcsBusyIntervals(
      ics,
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-03-01T00:00:00Z"),
      "UTC",
    );
    assert.deepEqual(
      busy.map((b) => b.start.toISOString().slice(0, 10)),
      ["2026-01-13", "2026-02-10"],
    );
  });

  it("parses parameters containing colons inside quotes", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      'DTSTART;TZID="UTC+00:00":20260615T140000',
      'DTEND;TZID="UTC+00:00":20260615T150000',
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const busy = parseIcsBusyIntervals(
      ics,
      new Date("2026-06-14T00:00:00Z"),
      new Date("2026-06-16T00:00:00Z"),
      "UTC",
    );
    assert.equal(busy.length, 1);
  });

  it("quotes CN containing colons and strips CRLF injection in buildIcsInvite", () => {
    const ics = buildIcsInvite({
      uid: "u1\r\nSUMMARY:BAD",
      title: "Call",
      startsAt: new Date("2026-06-01T18:00:00Z"),
      endsAt: new Date("2026-06-01T18:30:00Z"),
      organizerName: "Studio: Denver",
      organizerEmail: "a@b.com",
      attendeeName: "Client",
      attendeeEmail: "evil@b.com\r\nSUMMARY:INJECTED",
    });
    assert.ok(ics.includes('CN="Studio: Denver"'));
    assert.ok(!ics.includes("\r\nSUMMARY:INJECTED"));
    assert.ok(!ics.includes("\r\nSUMMARY:BAD"));
  });
});

describe("solar sunset & timezone math", () => {
  it("computes accurate sunsets across hemispheres and returns null for midnight sun", () => {
    const denSum = computeSunsetUtc(2026, 6, 21, 39.7392, -104.9903, "America/Denver");
    assert.ok(denSum);
    const pDen = utcToZonedParts(denSum, "America/Denver");
    assert.equal(pDen.dateKey, "2026-06-21");
    assert.ok(pDen.hour === 20 && pDen.minute >= 25 && pDen.minute <= 38);

    const sydWin = computeSunsetUtc(2026, 6, 21, -33.8688, 151.2093, "Australia/Sydney");
    assert.ok(sydWin);
    const pSyd = utcToZonedParts(sydWin, "Australia/Sydney");
    assert.equal(pSyd.dateKey, "2026-06-21");
    assert.ok(pSyd.hour === 16 && pSyd.minute >= 48 && pSyd.minute <= 59);

    const polar = computeSunsetUtc(2026, 6, 21, 69.6492, 18.9553, "Europe/Oslo");
    assert.equal(polar, null);
  });
});
