import { and, asc, eq, gt, gte, inArray, lt, ne, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  bookings,
  bookingTypes,
  clients,
  jobs,
  type BookingType,
  type DayAvailabilityRule,
  type DayKey,
  type WeeklyAvailability,
  type workspaces,
} from "../db/schema";
import { brandedPortalLink, resolveBrand, wrapBrandedEmailHtml } from "./brand";
import { sendEmail } from "./email";
import type { AppEnv } from "./env";
import {
  createGoogleCalendarEvent,
  getExternalBusyIntervals,
  getWorkspaceGoogleAccessToken,
} from "./google-calendar";
import { buildIcsInvite, type BusyInterval } from "./ical";
import { createClientToken, createId } from "./id";
import { createJobFromPackage } from "./jobs";
import { escapeHtml } from "./security";
import {
  addDaysToDateKey,
  computeSunsetUtc,
  DAY_KEYS,
  DAY_LABELS,
  formatClockTime12h,
  formatDateHeadingInTz,
  formatFullDateTimeInTz,
  formatTimeInTz,
  parseClockTime,
  parseDateKey,
  resolveStudioCoordinates,
  roundDateToNearestMinutes,
  utcToZonedParts,
  weekdayForDateKey,
  zonedWallTimeToUtc,
} from "./solar";
import { resolveStudioName } from "./studio";
import { recordProposalEvent } from "./tracking";

type WorkspaceRow = typeof workspaces.$inferSelect;

export const DEFAULT_CALL_WEEKLY_SCHEDULE: WeeklyAvailability = {
  sun: { mode: "by_request", note: "Weekends available by request" },
  mon: { mode: "fixed", startTime: "17:30", endTime: "19:30" },
  tue: { mode: "fixed", startTime: "17:30", endTime: "19:30" },
  wed: { mode: "fixed", startTime: "17:30", endTime: "19:30" },
  thu: { mode: "fixed", startTime: "17:30", endTime: "19:30" },
  fri: { mode: "fixed", startTime: "17:30", endTime: "19:30" },
  sat: { mode: "by_request", note: "Weekends available by request" },
};

export const DEFAULT_PORTRAIT_WEEKLY_SCHEDULE: WeeklyAvailability = {
  sun: { mode: "by_request", note: "Weekend sessions available by request" },
  mon: { mode: "sunset" },
  tue: { mode: "sunset" },
  wed: { mode: "sunset" },
  thu: { mode: "sunset" },
  fri: { mode: "sunset" },
  sat: { mode: "by_request", note: "Weekend sessions available by request" },
};

export function slugifyBookingType(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "session"
  );
}

/** Idempotently seed default Call + Golden-Hour Portrait booking types for a workspace. */
export async function ensureDefaultBookingTypes(
  db: Db,
  workspaceId: string,
): Promise<void> {
  const existing = await db.query.bookingTypes.findFirst({
    where: eq(bookingTypes.workspaceId, workspaceId),
    columns: { id: true },
  });
  if (existing) return;

  await db.insert(bookingTypes).values([
    {
      id: createId(),
      workspaceId,
      name: "Intro Phone Call",
      slug: "intro-call",
      kind: "call",
      description:
        "Quick chat to go over your wedding or session details, answer questions, and see if we're a great fit.",
      durationMinutes: 30,
      slotIntervalMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 15,
      minNoticeHours: 6,
      maxAdvanceDays: 30,
      scheduleMode: "fixed",
      sunsetOffsetStartMinutes: 90,
      sunsetOffsetEndMinutes: 0,
      sunsetRoundMinutes: 15,
      weeklySchedule: DEFAULT_CALL_WEEKLY_SCHEDULE,
      locationText: "Phone call (I'll call you at the number you provide)",
      active: true,
      sortOrder: 0,
    },
    {
      id: createId(),
      workspaceId,
      name: "Portrait Session",
      slug: "portrait-session",
      kind: "portrait",
      description:
        "Golden hour outdoor portrait session scheduled ~90 minutes before sunset for the best light.",
      durationMinutes: 90,
      slotIntervalMinutes: 15,
      bufferBeforeMinutes: 30,
      bufferAfterMinutes: 30,
      minNoticeHours: 24,
      maxAdvanceDays: 90,
      scheduleMode: "sunset",
      sunsetOffsetStartMinutes: 90,
      sunsetOffsetEndMinutes: 0,
      sunsetRoundMinutes: 15,
      weeklySchedule: DEFAULT_PORTRAIT_WEEKLY_SCHEDULE,
      locationText: "Outdoor location (confirmed after booking)",
      active: true,
      sortOrder: 1,
    },
  ]);
}

export function describeWeeklySchedule(bt: BookingType): string {
  const schedule = bt.weeklySchedule;
  const openDays: DayKey[] = [];
  const requestDays: DayKey[] = [];
  const sampleFixed: string[] = [];

  for (const key of DAY_KEYS) {
    const rule = schedule[key];
    if (!rule || rule.mode === "unavailable") continue;
    if (rule.mode === "by_request") {
      requestDays.push(key);
    } else {
      openDays.push(key);
      if (rule.mode === "fixed" && !sampleFixed.length) {
        sampleFixed.push(
          `${formatClockTime12h(rule.startTime)}–${formatClockTime12h(rule.endTime)}`,
        );
      }
    }
  }

  const formatDayGroup = (days: DayKey[]): string => {
    if (!days.length) return "";
    const monFri: DayKey[] = ["mon", "tue", "wed", "thu", "fri"];
    if (
      days.length === 5 &&
      monFri.every((d) => days.includes(d))
    ) {
      return "Mon–Fri";
    }
    if (days.length === 2 && days.includes("sat") && days.includes("sun")) {
      return "Sat–Sun";
    }
    if (days.length === 7) return "Daily";
    return days.map((d) => DAY_LABELS[d].short).join(", ");
  };

  const parts: string[] = [];
  if (openDays.length) {
    const dayStr = formatDayGroup(openDays);
    if (bt.scheduleMode === "sunset") {
      const endPart =
        bt.sunsetOffsetEndMinutes > 0
          ? `${bt.sunsetOffsetEndMinutes}m before sunset`
          : "sunset";
      parts.push(
        `${dayStr} ~${bt.sunsetOffsetStartMinutes}m before sunset to ${endPart} (nearest ${bt.sunsetRoundMinutes}m)`,
      );
    } else if (sampleFixed.length) {
      parts.push(`${dayStr} ${sampleFixed[0]}`);
    } else {
      parts.push(dayStr);
    }
  }
  if (requestDays.length) {
    parts.push(`${formatDayGroup(requestDays)} by request`);
  }
  return parts.join(" · ") || "No open days configured";
}

export type ComputedSlot = {
  startsAtIso: string;
  endsAtIso: string;
  startLabel: string;
  endLabel: string;
  rangeLabel: string;
};

export type ComputedDayAvailability = {
  dateKey: string;
  dayKey: DayKey;
  headingLabel: string;
  mode: "open" | "by_request" | "blocked" | "unavailable";
  sunsetTimeLabel: string | null;
  byRequestNote: string | null;
  slots: ComputedSlot[];
};

function overlapsAny(
  startMs: number,
  endMs: number,
  busy: { startMs: number; endMs: number }[],
): boolean {
  for (const b of busy) {
    if (startMs < b.endMs && endMs > b.startMs) {
      return true;
    }
  }
  return false;
}

/**
 * Compute bookable days & slots for a booking type, blocking out:
 * - Google Calendar busy blocks (OAuth FreeBusy)
 * - External private iCal (.ics) feed events
 * - Existing confirmed CRM bookings
 * - Existing booked/completed CRM jobs (all-day block for portraits; exact time window if timed)
 */
export async function computeAvailability(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  bookingType: BookingType;
  startDateKey?: string;
  days?: number;
  now?: Date;
}): Promise<{
  days: ComputedDayAvailability[];
  externalWarnings: string[];
  busyCount: number;
  coordinates: { latitude: number; longitude: number; label: string; isFallback: boolean };
}> {
  const { db, env, workspace, bookingType } = opts;
  const now = opts.now ?? new Date();
  const timeZone = workspace.timezone || "America/Denver";
  const todayParts = utcToZonedParts(now, timeZone);

  const startDateKey = opts.startDateKey && parseDateKey(opts.startDateKey)
    ? opts.startDateKey
    : todayParts.dateKey;
  const dayCount = Math.max(
    1,
    Math.min(opts.days ?? 21, Math.max(1, bookingType.maxAdvanceDays + 1)),
  );
  const endDateKeyExclusive = addDaysToDateKey(startDateKey, dayCount);

  const startParsed = parseDateKey(startDateKey)!;
  const endParsed = parseDateKey(endDateKeyExclusive)!;
  const rangeStartUtc = zonedWallTimeToUtc(
    startParsed.year,
    startParsed.month,
    startParsed.day,
    0,
    0,
    timeZone,
  );
  const rangeEndUtc = zonedWallTimeToUtc(
    endParsed.year,
    endParsed.month,
    endParsed.day,
    23,
    59,
    timeZone,
  );

  const [existingBookings, existingJobs, external] = await Promise.all([
    db.query.bookings.findMany({
      where: and(
        eq(bookings.workspaceId, workspace.id),
        eq(bookings.status, "confirmed"),
        lt(bookings.startsAt, rangeEndUtc),
        gte(bookings.endsAt, rangeStartUtc),
      ),
    }),
    db.query.jobs.findMany({
      where: and(
        eq(jobs.workspaceId, workspace.id),
        gte(jobs.eventDate, new Date(rangeStartUtc.getTime() - 86_400_000)),
        lt(jobs.eventDate, new Date(rangeEndUtc.getTime() + 86_400_000)),
        ne(jobs.status, "cancelled"),
      ),
      columns: { id: true, title: true, status: true, eventDate: true },
    }),
    getExternalBusyIntervals(workspace, env, rangeStartUtc, rangeEndUtc),
  ]);

  const bufferBeforeMs = Math.max(0, bookingType.bufferBeforeMinutes) * 60_000;
  const bufferAfterMs = Math.max(0, bookingType.bufferAfterMinutes) * 60_000;

  const busyIntervals: BusyInterval[] = [...external.intervals];

  // Expand existing CRM bookings by the type's trailing/leading buffer so back-to-back
  // bookings respect bufferAfter (not just the new slot's bufferBefore).
  for (const b of existingBookings) {
    busyIntervals.push({
      start: new Date(b.startsAt.getTime() - bufferBeforeMs),
      end: new Date(b.endsAt.getTime() + bufferAfterMs),
      source: "Simple CRM booking",
    });
  }

  // Booked/completed jobs block the whole day for portrait sessions (e.g. a wedding day),
  // and block a 2-hour window around their timestamp for calls.
  for (const j of existingJobs) {
    if (j.status !== "booked" && j.status !== "completed" && j.status !== "contract_signed") {
      continue;
    }
    const jp = utcToZonedParts(j.eventDate, timeZone);
    if (bookingType.kind === "portrait") {
      busyIntervals.push({
        start: zonedWallTimeToUtc(jp.year, jp.month, jp.day, 0, 0, timeZone),
        end: zonedWallTimeToUtc(jp.year, jp.month, jp.day, 23, 59, timeZone),
        source: `CRM job: ${j.title}`,
        allDay: true,
      });
    } else {
      busyIntervals.push({
        start: j.eventDate,
        end: new Date(j.eventDate.getTime() + 2 * 3_600_000),
        source: `CRM job: ${j.title}`,
      });
    }
  }

  const busyMs = busyIntervals.map((b) => ({
    startMs: b.start.getTime(),
    endMs: b.end.getTime(),
    allDay: Boolean(b.allDay) || b.end.getTime() - b.start.getTime() >= 20 * 3_600_000,
    isCrmBooking: b.source === "Simple CRM booking",
  }));

  const minNoticeCutoffMs = now.getTime() + bookingType.minNoticeHours * 3_600_000;
  const maxAdvanceCutoffMs = now.getTime() + bookingType.maxAdvanceDays * 86_400_000;
  const durationMs = bookingType.durationMinutes * 60_000;
  const intervalMs = Math.max(5, bookingType.slotIntervalMinutes) * 60_000;

  const coordinates = resolveStudioCoordinates(workspace);
  const days: ComputedDayAvailability[] = [];

  for (let i = 0; i < dayCount; i++) {
    const dateKey = addDaysToDateKey(startDateKey, i);
    const parsed = parseDateKey(dateKey)!;
    const dayKey = weekdayForDateKey(dateKey);
    const rule: DayAvailabilityRule = bookingType.weeklySchedule[dayKey] ?? {
      mode: "unavailable",
    };

    const middayUtc = zonedWallTimeToUtc(parsed.year, parsed.month, parsed.day, 12, 0, timeZone);
    const headingLabel = formatDateHeadingInTz(middayUtc, timeZone);

    if (middayUtc.getTime() > maxAdvanceCutoffMs + 86_400_000) {
      continue;
    }

    const sunsetUtc =
      bookingType.scheduleMode === "sunset" || rule.mode === "sunset"
        ? computeSunsetUtc(
            parsed.year,
            parsed.month,
            parsed.day,
            coordinates.latitude,
            coordinates.longitude,
            timeZone,
          )
        : null;
    const sunsetTimeLabel = sunsetUtc ? formatTimeInTz(sunsetUtc, timeZone) : null;

    if (rule.mode === "unavailable") {
      days.push({
        dateKey,
        dayKey,
        headingLabel,
        mode: "unavailable",
        sunsetTimeLabel,
        byRequestNote: null,
        slots: [],
      });
      continue;
    }

    if (rule.mode === "by_request") {
      const dayStartMs = zonedWallTimeToUtc(
        parsed.year,
        parsed.month,
        parsed.day,
        0,
        0,
        timeZone,
      ).getTime();
      const dayEndMs = zonedWallTimeToUtc(
        parsed.year,
        parsed.month,
        parsed.day,
        23,
        59,
        timeZone,
      ).getTime();

      if (dayEndMs < minNoticeCutoffMs || dayStartMs > maxAdvanceCutoffMs) {
        days.push({
          dateKey,
          dayKey,
          headingLabel,
          mode: "unavailable",
          sunsetTimeLabel,
          byRequestNote: null,
          slots: [],
        });
        continue;
      }

      const blockedAllDay = busyMs.some(
        (b) => b.allDay && b.startMs < dayEndMs && b.endMs > dayStartMs,
      );
      days.push({
        dateKey,
        dayKey,
        headingLabel,
        mode: blockedAllDay ? "blocked" : "by_request",
        sunsetTimeLabel,
        byRequestNote: rule.note?.trim() || "Available by request — submit your preferred time",
        slots: [],
      });
      continue;
    }

    // Compute candidate window [windowStartUtc, windowEndUtc]
    let windowStartUtc: Date | null = null;
    let windowEndUtc: Date | null = null;

    if (rule.mode === "sunset" || bookingType.scheduleMode === "sunset") {
      if (sunsetUtc) {
        const rawStart = new Date(
          sunsetUtc.getTime() - bookingType.sunsetOffsetStartMinutes * 60_000,
        );
        const rawEnd = new Date(
          sunsetUtc.getTime() - bookingType.sunsetOffsetEndMinutes * 60_000,
        );
        const step = bookingType.sunsetRoundMinutes || 15;
        windowStartUtc = roundDateToNearestMinutes(rawStart, step);
        const roundedEnd = roundDateToNearestMinutes(rawEnd, step);
        // Ensure rounding never shrinks the window below a single session duration.
        windowEndUtc =
          roundedEnd.getTime() - windowStartUtc.getTime() < durationMs
            ? new Date(windowStartUtc.getTime() + durationMs)
            : roundedEnd;
      }
    } else if (rule.mode === "fixed") {
      const s = parseClockTime(rule.startTime);
      const e = parseClockTime(rule.endTime);
      if (s && e) {
        windowStartUtc = zonedWallTimeToUtc(
          parsed.year,
          parsed.month,
          parsed.day,
          s.hour,
          s.minute,
          timeZone,
        );
        windowEndUtc = zonedWallTimeToUtc(
          parsed.year,
          parsed.month,
          parsed.day,
          e.hour,
          e.minute,
          timeZone,
        );
      }
    }

    if (!windowStartUtc || !windowEndUtc || windowEndUtc <= windowStartUtc) {
      days.push({
        dateKey,
        dayKey,
        headingLabel,
        mode: "unavailable",
        sunsetTimeLabel,
        byRequestNote: null,
        slots: [],
      });
      continue;
    }

    const slots: ComputedSlot[] = [];
    for (
      let cursorMs = windowStartUtc.getTime();
      cursorMs + durationMs <= windowEndUtc.getTime();
      cursorMs += intervalMs
    ) {
      const slotEndMs = cursorMs + durationMs;
      if (cursorMs < minNoticeCutoffMs || cursorMs > maxAdvanceCutoffMs) {
        continue;
      }
      const slotBusy = busyMs.some((b) =>
        b.isCrmBooking
          ? cursorMs < b.endMs && slotEndMs > b.startMs
          : cursorMs - bufferBeforeMs < b.endMs && slotEndMs + bufferAfterMs > b.startMs,
      );
      if (slotBusy) {
        continue;
      }
      const sDate = new Date(cursorMs);
      const eDate = new Date(slotEndMs);
      const startLabel = formatTimeInTz(sDate, timeZone);
      const endLabel = formatTimeInTz(eDate, timeZone);
      slots.push({
        startsAtIso: sDate.toISOString(),
        endsAtIso: eDate.toISOString(),
        startLabel,
        endLabel,
        rangeLabel: `${startLabel} – ${endLabel}`,
      });
    }

    days.push({
      dateKey,
      dayKey,
      headingLabel,
      mode: slots.length > 0 ? "open" : "blocked",
      sunsetTimeLabel,
      byRequestNote: null,
      slots,
    });
  }

  return {
    days,
    externalWarnings: external.warnings,
    busyCount: external.intervals.length,
    coordinates,
  };
}

/**
 * Batch-check whether each [startsAt, endsAt] slot is free against CRM bookings,
 * booked CRM jobs, Google Calendar FreeBusy, and external iCal feeds using a single
 * DB + external fetch across the union window.
 */
export async function checkSlotsAvailability(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  slots: { id: string; startsAt: Date; endsAt: Date }[];
  bookingKind?: BookingType["kind"];
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  excludeBookingId?: string;
  skipExternal?: boolean;
}): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  if (!opts.slots.length) return result;

  const { db, env, workspace } = opts;
  const timeZone = workspace.timezone || "America/Denver";
  const bufBeforeMs = Math.max(0, opts.bufferBeforeMinutes ?? 0) * 60_000;
  const bufAfterMs = Math.max(0, opts.bufferAfterMinutes ?? 0) * 60_000;
  const maxBufMs = Math.max(bufBeforeMs, bufAfterMs);

  let minStartMs = Number.POSITIVE_INFINITY;
  let maxEndMs = Number.NEGATIVE_INFINITY;
  for (const s of opts.slots) {
    if (s.startsAt.getTime() < minStartMs) minStartMs = s.startsAt.getTime();
    if (s.endsAt.getTime() > maxEndMs) maxEndMs = s.endsAt.getTime();
  }

  const queryStart = new Date(minStartMs - maxBufMs);
  const queryEnd = new Date(maxEndMs + maxBufMs);

  const [conflicts, committedJobs, external] = await Promise.all([
    db.query.bookings.findMany({
      where: and(
        eq(bookings.workspaceId, workspace.id),
        eq(bookings.status, "confirmed"),
        lt(bookings.startsAt, queryEnd),
        gt(bookings.endsAt, queryStart),
      ),
      columns: { id: true, startsAt: true, endsAt: true },
    }),
    db.query.jobs.findMany({
      where: and(
        eq(jobs.workspaceId, workspace.id),
        inArray(jobs.status, ["booked", "completed", "contract_signed"]),
        gte(jobs.eventDate, new Date(queryStart.getTime() - 86_400_000)),
        lt(jobs.eventDate, new Date(queryEnd.getTime() + 86_400_000)),
      ),
      columns: { id: true, eventDate: true },
    }),
    opts.skipExternal
      ? Promise.resolve({ intervals: [] as BusyInterval[], warnings: [] as string[] })
      : getExternalBusyIntervals(workspace, env, queryStart, queryEnd),
  ]);

  const crmBookingBlocks = conflicts
    .filter((c) => !opts.excludeBookingId || c.id !== opts.excludeBookingId)
    .map((c) => ({
      startMs: c.startsAt.getTime() - bufBeforeMs,
      endMs: c.endsAt.getTime() + bufAfterMs,
    }));

  const externalAndJobBlocks: { startMs: number; endMs: number }[] = external.intervals.map(
    (b) => ({
      startMs: b.start.getTime(),
      endMs: b.end.getTime(),
    }),
  );

  for (const j of committedJobs) {
    if (opts.bookingKind === "portrait") {
      const jp = utcToZonedParts(j.eventDate, timeZone);
      externalAndJobBlocks.push({
        startMs: zonedWallTimeToUtc(jp.year, jp.month, jp.day, 0, 0, timeZone).getTime(),
        endMs: zonedWallTimeToUtc(jp.year, jp.month, jp.day, 23, 59, timeZone).getTime(),
      });
    } else {
      externalAndJobBlocks.push({
        startMs: j.eventDate.getTime(),
        endMs: j.eventDate.getTime() + 2 * 3_600_000,
      });
    }
  }

  for (const s of opts.slots) {
    const startMs = s.startsAt.getTime();
    const endMs = s.endsAt.getTime();
    const blockedByBooking = overlapsAny(startMs, endMs, crmBookingBlocks);
    const blockedByOther = overlapsAny(
      startMs - bufBeforeMs,
      endMs + bufAfterMs,
      externalAndJobBlocks,
    );
    result.set(s.id, !blockedByBooking && !blockedByOther);
  }

  return result;
}

/** Check whether a specific [startsAt, endsAt] slot is still free (Google Calendar + CRM). */
export async function isSlotAvailable(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  startsAt: Date;
  endsAt: Date;
  bookingKind?: BookingType["kind"];
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  excludeBookingId?: string;
  skipExternal?: boolean;
}): Promise<boolean> {
  const results = await checkSlotsAvailability({
    db: opts.db,
    env: opts.env,
    workspace: opts.workspace,
    slots: [{ id: "single", startsAt: opts.startsAt, endsAt: opts.endsAt }],
    bookingKind: opts.bookingKind,
    bufferBeforeMinutes: opts.bufferBeforeMinutes,
    bufferAfterMinutes: opts.bufferAfterMinutes,
    excludeBookingId: opts.excludeBookingId,
    skipExternal: opts.skipExternal,
  });
  return results.get("single") ?? false;
}

/**
 * Create a confirmed booking (or "by request" inquiry), optionally auto-creating a
 * portrait job + Google Calendar event + sending branded confirmation emails with .ics invite.
 */
export async function createBookingRecord(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  bookingType: BookingType | null;
  status: "confirmed" | "requested";
  startsAt: Date;
  endsAt: Date;
  clientName: string;
  clientEmail: string;
  clientPhone?: string | null;
  notes?: string | null;
  requestedDateLabel?: string | null;
  jobId?: string | null;
  clientId?: string | null;
  titleOverride?: string;
}): Promise<{
  bookingId: string;
  cancelToken: string;
  jobClientToken: string | null;
  googleEventId: string | null;
}> {
  const { db, env, workspace, bookingType, status, startsAt, endsAt } = opts;
  const studioName = resolveStudioName(workspace);
  const brand = resolveBrand(workspace);
  const timeZone = workspace.timezone || "America/Denver";
  const bookingTitle =
    opts.titleOverride ||
    (bookingType ? `${bookingType.name} — ${opts.clientName}` : `Booking — ${opts.clientName}`);

  let resolvedJobId = opts.jobId ?? null;
  let resolvedClientId = opts.clientId ?? null;
  let jobClientToken: string | null = null;

  // Match an existing client by email (case-insensitive) if none provided.
  if (!resolvedClientId) {
    const existingClient = await db.query.clients.findFirst({
      where: and(
        eq(clients.workspaceId, workspace.id),
        sql`lower(${clients.email}) = ${opts.clientEmail.trim().toLowerCase()}`,
      ),
      columns: { id: true },
    });
    if (existingClient) {
      resolvedClientId = existingClient.id;
    }
  }

  // If this is a confirmed portrait booking linked to a package, auto-create the job
  // so the client can go straight into contract signing + PayPal retainer!
  if (status === "confirmed" && !resolvedJobId && bookingType?.packageId) {
    try {
      const created = await createJobFromPackage(db, {
        workspaceId: workspace.id,
        packageId: bookingType.packageId,
        existingClientId: resolvedClientId ?? undefined,
        preserveExistingClient: true,
        clientName: opts.clientName,
        clientEmail: opts.clientEmail,
        phone: opts.clientPhone ?? undefined,
        eventDate: startsAt,
        title: bookingTitle,
        notes: opts.notes ?? undefined,
      });
      resolvedJobId = created.jobId;
      jobClientToken = created.clientToken;
    } catch (err) {
      console.error("Could not auto-create job for booking", err);
    }
  }

  // Sync to Google Calendar if OAuth is connected & booking is confirmed.
  let googleEventId: string | null = null;
  if (status === "confirmed" && workspace.googleCalendarRefreshTokenEnc) {
    try {
      const accessToken = await getWorkspaceGoogleAccessToken(workspace, env);
      if (accessToken) {
        const writeCalId = workspace.googleCalendarWriteId || "primary";
        const descLines = [
          `Client: ${opts.clientName} (${opts.clientEmail})`,
          opts.clientPhone ? `Phone: ${opts.clientPhone}` : null,
          opts.notes ? `Notes: ${opts.notes}` : null,
          `Booked via ${studioName} · Simple CRM`,
        ].filter(Boolean);
        googleEventId = await createGoogleCalendarEvent(accessToken, writeCalId, {
          summary: bookingTitle,
          description: descLines.join("\n"),
          location: bookingType?.locationText ?? undefined,
          startsAt,
          endsAt,
          attendeeEmail: opts.clientEmail,
          attendeeName: opts.clientName,
        });
      }
    } catch (err) {
      console.error("Google Calendar write failed", err);
    }
  }

  const bookingId = createId();
  const cancelToken = createClientToken();

  await db.insert(bookings).values({
    id: bookingId,
    workspaceId: workspace.id,
    bookingTypeId: bookingType?.id ?? null,
    jobId: resolvedJobId,
    clientId: resolvedClientId,
    status,
    startsAt,
    endsAt,
    clientName: opts.clientName,
    clientEmail: opts.clientEmail,
    clientPhone: opts.clientPhone || null,
    notes: opts.notes || null,
    requestedDateLabel: opts.requestedDateLabel || null,
    googleEventId,
    cancelToken,
  });

  const whenLabel = formatFullDateTimeInTz(startsAt, timeZone);

  if (resolvedJobId && status === "confirmed") {
    try {
      await recordProposalEvent(db, {
        workspaceId: workspace.id,
        jobId: resolvedJobId,
        type: bookingType?.kind === "portrait" ? "session_booked" : "call_booked",
        metadata: {
          bookingId,
          when: whenLabel,
          bookingTypeName: bookingType?.name ?? "Call",
        },
      });
    } catch (err) {
      console.error("Failed to log booking event", err);
    }
  }

  // Build .ics calendar attachment for confirmed bookings.
  const icsContent =
    status === "confirmed"
      ? buildIcsInvite({
          uid: bookingId,
          title: bookingTitle,
          description: [
            bookingType?.description,
            opts.notes ? `Client notes: ${opts.notes}` : null,
          ]
            .filter(Boolean)
            .join("\n\n"),
          location: bookingType?.locationText,
          startsAt,
          endsAt,
          organizerName: studioName,
          organizerEmail: workspace.contactEmail,
          attendeeName: opts.clientName,
          attendeeEmail: opts.clientEmail,
        })
      : null;

  const attachments = icsContent
    ? [
        {
          filename: "booking.ics",
          content: icsContent,
          contentType: "text/calendar; method=REQUEST",
        },
      ]
    : undefined;

  const portalUrl = jobClientToken
    ? new URL(`/c/${encodeURIComponent(jobClientToken)}`, env.APP_URL).toString()
    : null;
  const icsDownloadUrl = new URL(
    `/api/book/ics/${encodeURIComponent(cancelToken)}`,
    env.APP_URL,
  ).toString();

  const emailTasks: Promise<unknown>[] = [];

  // 1) Email client
  emailTasks.push(
    (async () => {
      try {
        const clientSubject =
          status === "confirmed"
            ? `Confirmed: ${bookingType?.name ?? "Booking"} with ${studioName} (${formatDateHeadingInTz(startsAt, timeZone)})`
            : `Request received: ${bookingType?.name ?? "Booking"} with ${studioName}`;

        const clientBodyHtml =
          status === "confirmed"
            ? `<p style="margin:0 0 12px;">Hi ${escapeHtml(opts.clientName)},</p>
<p style="margin:0 0 12px;">Your <strong>${escapeHtml(bookingType?.name ?? "appointment")}</strong> with ${escapeHtml(studioName)} is confirmed!</p>
<div style="margin:16px 0;padding:14px 16px;border-radius:10px;border:1px solid #e7e5e4;background:#ffffff;">
  <p style="margin:0 0 4px;font-weight:600;color:#1c1917;">${escapeHtml(whenLabel)} (${escapeHtml(timeZone)})</p>
  ${bookingType?.locationText ? `<p style="margin:0;font-size:14px;color:#57534e;">${escapeHtml(bookingType.locationText)}</p>` : ""}
</div>
${portalUrl ? brandedPortalLink(portalUrl, "Continue to contract & payment", brand.accentColor) : ""}
<p style="margin:16px 0 0;font-size:13px;color:#57534e;">A calendar invite is attached, or <a href="${escapeHtml(icsDownloadUrl)}" style="color:${brand.accentColor};">download the .ics file</a>.</p>`
            : `<p style="margin:0 0 12px;">Hi ${escapeHtml(opts.clientName)},</p>
<p style="margin:0 0 12px;">Thanks for requesting a <strong>${escapeHtml(bookingType?.name ?? "date")}</strong> on <strong>${escapeHtml(formatDateHeadingInTz(startsAt, timeZone))}</strong>${opts.requestedDateLabel ? ` (${escapeHtml(opts.requestedDateLabel)})` : ""}.</p>
<p style="margin:0;">We'll review our schedule and follow up shortly to confirm!</p>`;

        await sendEmail(db, env, {
          workspaceId: workspace.id,
          jobId: resolvedJobId ?? undefined,
          kind: status === "confirmed" ? "booking_confirmation" : "booking_request",
          to: opts.clientEmail,
          replyTo: workspace.contactEmail,
          subject: clientSubject,
          html: wrapBrandedEmailHtml({
            brand,
            studioName,
            studioInfo: workspace,
            bodyHtml: clientBodyHtml,
          }),
          attachments,
        });
      } catch (err) {
        console.error("Failed to send client booking email", err);
      }
    })(),
  );

  // 2) Notify studio owner
  if (workspace.contactEmail) {
    emailTasks.push(
      (async () => {
        try {
          const manageUrl = new URL("/app/scheduling", env.APP_URL).toString();
          const studioSubject =
            status === "confirmed"
              ? `New booking: ${opts.clientName} — ${bookingType?.name ?? "Appointment"}`
              : `New date request: ${opts.clientName} — ${formatDateHeadingInTz(startsAt, timeZone)}`;
          const studioBodyHtml = `<p style="margin:0 0 12px;"><strong>${escapeHtml(opts.clientName)}</strong> (${escapeHtml(opts.clientEmail)}${opts.clientPhone ? ` · ${escapeHtml(opts.clientPhone)}` : ""}) ${status === "confirmed" ? "booked" : "requested"} <strong>${escapeHtml(bookingType?.name ?? "an appointment")}</strong>.</p>
<div style="margin:14px 0;padding:14px 16px;border-radius:10px;border:1px solid #e7e5e4;background:#ffffff;">
  <p style="margin:0 0 4px;font-weight:600;">${status === "confirmed" ? escapeHtml(whenLabel) : `${escapeHtml(formatDateHeadingInTz(startsAt, timeZone))} (By request)`}</p>
  ${opts.requestedDateLabel ? `<p style="margin:0 0 4px;font-size:14px;color:#57534e;">Preferred time: ${escapeHtml(opts.requestedDateLabel)}</p>` : ""}
  ${opts.notes ? `<p style="margin:0;font-size:14px;color:#57534e;">Notes: ${escapeHtml(opts.notes)}</p>` : ""}
</div>
${brandedPortalLink(manageUrl, status === "confirmed" ? "View in Scheduling" : "Review & confirm request", brand.accentColor)}`;

          await sendEmail(db, env, {
            workspaceId: workspace.id,
            jobId: resolvedJobId ?? undefined,
            kind: status === "confirmed" ? "booking_confirmation" : "booking_request",
            to: workspace.contactEmail!,
            replyTo: opts.clientEmail,
            subject: studioSubject,
            html: wrapBrandedEmailHtml({
              brand,
              studioName,
              bodyHtml: studioBodyHtml,
            }),
            attachments,
          });
        } catch (err) {
          console.error("Failed to send studio booking notification", err);
        }
      })(),
    );
  }

  await Promise.all(emailTasks);

  return { bookingId, cancelToken, jobClientToken, googleEventId };
}

/** Pick the first active call booking type (or any active booking type) for proposing call times on a job. */
export async function getPrimaryCallBookingType(
  db: Db,
  workspaceId: string,
): Promise<BookingType | null> {
  const existing = await db.query.bookingTypes.findMany({
    where: eq(bookingTypes.workspaceId, workspaceId),
    orderBy: [asc(bookingTypes.sortOrder), asc(bookingTypes.createdAt)],
  });
  const list =
    existing.length > 0
      ? existing
      : (await ensureDefaultBookingTypes(db, workspaceId),
        await db.query.bookingTypes.findMany({
          where: eq(bookingTypes.workspaceId, workspaceId),
          orderBy: [asc(bookingTypes.sortOrder), asc(bookingTypes.createdAt)],
        }));
  const active = list.filter((bt) => bt.active);
  return active.find((bt) => bt.kind === "call") ?? active[0] ?? null;
}
