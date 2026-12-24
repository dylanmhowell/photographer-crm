import { isValidTimeZone } from "./security";
import {
  addDaysToDateKey,
  formatDateKey,
  parseDateKey,
  utcToZonedParts,
  zonedWallTimeToUtc,
} from "./solar";

export type BusyInterval = {
  start: Date;
  end: Date;
  summary?: string;
  source?: string;
  allDay?: boolean;
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatIcsUtc(date: Date): string {
  return (
    `${date.getUTCFullYear()}` +
    `${pad2(date.getUTCMonth() + 1)}` +
    `${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}` +
    `${pad2(date.getUTCMinutes())}` +
    `${pad2(date.getUTCSeconds())}Z`
  );
}

function escapeIcsText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replace(/\r?\n/g, "\\n");
}

function stripControlAndNewlines(value: string): string {
  return value.replace(/[\r\n\0]+/g, "").trim();
}

function formatIcsParamValue(value: string): string {
  const cleaned = stripControlAndNewlines(value).replaceAll('"', "'");
  if (/[;:,]/.test(cleaned)) {
    return `"${cleaned}"`;
  }
  return cleaned;
}

function foldIcsLine(line: string): string {
  if (line.length <= 75) return line;
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    const chunkLen = i === 0 ? 75 : 74;
    out.push((i === 0 ? "" : " ") + line.slice(i, i + chunkLen));
    i += chunkLen;
  }
  return out.join("\r\n");
}

/** Generate an RFC 5545 .ics calendar invite for a confirmed booking. */
export function buildIcsInvite(opts: {
  uid: string;
  title: string;
  description?: string | null;
  location?: string | null;
  startsAt: Date;
  endsAt: Date;
  organizerName?: string | null;
  organizerEmail?: string | null;
  attendeeName?: string | null;
  attendeeEmail?: string | null;
}): string {
  const safeUid = stripControlAndNewlines(opts.uid);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Simple CRM//Scheduling//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    `UID:${safeUid}@simple-crm`,
    `DTSTAMP:${formatIcsUtc(new Date())}`,
    `DTSTART:${formatIcsUtc(opts.startsAt)}`,
    `DTEND:${formatIcsUtc(opts.endsAt)}`,
    `SUMMARY:${escapeIcsText(opts.title)}`,
  ];

  if (opts.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(opts.description)}`);
  }
  if (opts.location) {
    lines.push(`LOCATION:${escapeIcsText(opts.location)}`);
  }
  if (opts.organizerEmail) {
    const safeEmail = stripControlAndNewlines(opts.organizerEmail);
    const cn = opts.organizerName
      ? `;CN=${formatIcsParamValue(opts.organizerName)}`
      : "";
    lines.push(`ORGANIZER${cn}:mailto:${safeEmail}`);
  }
  if (opts.attendeeEmail) {
    const safeEmail = stripControlAndNewlines(opts.attendeeEmail);
    const cn = opts.attendeeName
      ? `;CN=${formatIcsParamValue(opts.attendeeName)}`
      : "";
    lines.push(
      `ATTENDEE${cn};ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED:mailto:${safeEmail}`,
    );
  }

  lines.push("STATUS:CONFIRMED", "END:VEVENT", "END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

// --- Pure-TS RFC 5545 .ics parser for reading Google / iCloud / Outlook busy times ---

const WINDOWS_TZ_FALLBACKS: Record<string, string> = {
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "Central Standard Time": "America/Chicago",
  "Eastern Standard Time": "America/New_York",
  "US Mountain Standard Time": "America/Phoenix",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "GMT Standard Time": "Europe/London",
  UTC: "UTC",
};

function resolveIcsTz(rawTz: string | undefined, defaultTz: string): string {
  if (!rawTz) return defaultTz;
  const cleaned = rawTz.replace(/^"|"$/g, "").trim();
  if (isValidTimeZone(cleaned)) return cleaned;
  const mapped = WINDOWS_TZ_FALLBACKS[cleaned];
  if (mapped && isValidTimeZone(mapped)) return mapped;
  return defaultTz;
}

function parseIcsDateValue(
  rawValue: string,
  params: Record<string, string>,
  defaultTimeZone: string,
): { date: Date; allDay: boolean; timeZone: string } | null {
  const value = rawValue.trim();
  const tz = resolveIcsTz(params.TZID, defaultTimeZone);

  // All-day date: YYYYMMDD
  const dateOnly = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly || params.VALUE === "DATE") {
    if (!dateOnly) return null;
    const [, y, mo, d] = dateOnly;
    return {
      date: zonedWallTimeToUtc(Number(y), Number(mo), Number(d), 0, 0, tz),
      allDay: true,
      timeZone: tz,
    };
  }

  // Date-time: YYYYMMDDTHHMMSS(Z?)
  const dt = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!dt) return null;
  const [, y, mo, d, h, mi, s, zFlag] = dt;
  if (zFlag === "Z") {
    return {
      date: new Date(
        Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)),
      ),
      allDay: false,
      timeZone: "UTC",
    };
  }
  return {
    date: zonedWallTimeToUtc(
      Number(y),
      Number(mo),
      Number(d),
      Number(h),
      Number(mi),
      tz,
      Number(s),
    ),
    allDay: false,
    timeZone: tz,
  };
}

function parseIcsDurationMs(raw: string): number | null {
  const m = raw
    .trim()
    .match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const weeks = Number(m[2] ?? 0);
  const days = Number(m[3] ?? 0);
  const hours = Number(m[4] ?? 0);
  const minutes = Number(m[5] ?? 0);
  const seconds = Number(m[6] ?? 0);
  const totalMs =
    ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  return totalMs > 0 ? sign * totalMs : null;
}

const RRULE_WEEKDAY: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

type ParsedByDay = {
  ordinal: number | null;
  weekday: number;
};

function parseByDayList(raw: string): ParsedByDay[] {
  const out: ParsedByDay[] = [];
  for (const token of raw.split(",")) {
    const m = token.trim().toUpperCase().match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/);
    if (!m) continue;
    const wd = RRULE_WEEKDAY[m[2]!];
    if (wd === undefined) continue;
    out.push({
      ordinal: m[1] ? Number(m[1]) : null,
      weekday: wd,
    });
  }
  return out;
}

function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function daysMatchingByDayInMonth(
  year: number,
  month: number,
  byDays: ParsedByDay[],
): number[] {
  const totalDays = daysInCalendarMonth(year, month);
  const matching = new Set<number>();

  for (const spec of byDays) {
    const allForWeekday: number[] = [];
    for (let day = 1; day <= totalDays; day++) {
      if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() === spec.weekday) {
        allForWeekday.push(day);
      }
    }
    if (spec.ordinal === null) {
      for (const day of allForWeekday) matching.add(day);
    } else if (spec.ordinal > 0) {
      const target = allForWeekday[spec.ordinal - 1];
      if (target !== undefined) matching.add(target);
    } else if (spec.ordinal < 0) {
      const target = allForWeekday[allForWeekday.length + spec.ordinal];
      if (target !== undefined) matching.add(target);
    }
  }

  return [...matching].sort((a, b) => a - b);
}

function daysBetweenDateKeys(fromKey: string, toKey: string): number {
  const a = parseDateKey(fromKey);
  const b = parseDateKey(toKey);
  if (!a || !b) return 0;
  const aMs = Date.UTC(a.year, a.month - 1, a.day);
  const bMs = Date.UTC(b.year, b.month - 1, b.day);
  return Math.floor((bMs - aMs) / 86_400_000);
}

function expandRruleOccurrences(opts: {
  start: Date;
  eventTimeZone: string;
  durationMs: number;
  rruleRaw: string;
  exdateStarts: Set<number>;
  rangeStart: Date;
  rangeEnd: Date;
  defaultTimeZone: string;
}): { start: Date; end: Date }[] {
  const {
    start,
    eventTimeZone,
    durationMs,
    rruleRaw,
    exdateStarts,
    rangeStart,
    rangeEnd,
    defaultTimeZone,
  } = opts;
  const parts: Record<string, string> = {};
  for (const segment of rruleRaw.split(";")) {
    const eqIdx = segment.indexOf("=");
    if (eqIdx <= 0) continue;
    parts[segment.slice(0, eqIdx).toUpperCase()] = segment.slice(eqIdx + 1);
  }

  const freq = parts.FREQ;
  if (!freq) return [];
  const interval = Math.max(1, Number(parts.INTERVAL ?? 1) || 1);
  const hasCount = Boolean(parts.COUNT);
  const countLimit = hasCount
    ? Math.min(5000, Math.max(1, Number(parts.COUNT) || 1))
    : Number.POSITIVE_INFINITY;

  let untilMs = rangeEnd.getTime();
  if (parts.UNTIL) {
    const parsedUntil = parseIcsDateValue(parts.UNTIL, {}, defaultTimeZone);
    if (parsedUntil) {
      // RFC 5545: date-only UNTIL is inclusive of the entire day.
      const untilInstant = parsedUntil.allDay
        ? parsedUntil.date.getTime() + 86_400_000 - 1
        : parsedUntil.date.getTime();
      untilMs = Math.min(untilMs, untilInstant);
    }
  }
  if (untilMs < start.getTime()) return [];

  const byDaySpecs = parts.BYDAY ? parseByDayList(parts.BYDAY) : null;
  const startLocal = utcToZonedParts(start, eventTimeZone);
  const startMs = start.getTime();
  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  const rangeStartKey = utcToZonedParts(
    new Date(rangeStartMs - durationMs - 86_400_000),
    eventTimeZone,
  ).dateKey;

  const toUtcOccurrence = (dateKey: string): number => {
    const p = parseDateKey(dateKey)!;
    return zonedWallTimeToUtc(
      p.year,
      p.month,
      p.day,
      startLocal.hour,
      startLocal.minute,
      eventTimeZone,
      startLocal.second,
    ).getTime();
  };

  const results: { start: Date; end: Date }[] = [];
  let produced = 0;

  const pushIfInRange = (occStartMs: number): boolean => {
    if (occStartMs > untilMs) return false;
    produced += 1;
    if (!exdateStarts.has(occStartMs)) {
      const occEndMs = occStartMs + durationMs;
      if (occEndMs > rangeStartMs && occStartMs < rangeEndMs) {
        results.push({ start: new Date(occStartMs), end: new Date(occEndMs) });
      }
    }
    return produced < countLimit;
  };

  if (freq === "DAILY") {
    let stepIdx = 0;
    // Without COUNT, fast-forward directly near rangeStart so multi-year daily rules never truncate.
    if (!hasCount && rangeStartKey > startLocal.dateKey) {
      const diffDays = daysBetweenDateKeys(startLocal.dateKey, rangeStartKey);
      if (diffDays > 0) {
        stepIdx = Math.floor(diffDays / interval);
      }
    }
    let safety = 0;
    while (safety++ < 5000) {
      const dateKey = addDaysToDateKey(startLocal.dateKey, stepIdx * interval);
      const occ = toUtcOccurrence(dateKey);
      if (occ > untilMs) break;
      if (!pushIfInRange(occ)) break;
      stepIdx += 1;
    }
    return results;
  }

  if (freq === "WEEKLY") {
    const targetWeekdays =
      byDaySpecs && byDaySpecs.length
        ? [...new Set(byDaySpecs.map((b) => b.weekday))].sort((a, b) => a - b)
        : [startLocal.weekday];
    // Align to Sunday of the starting local calendar week.
    const week0SundayKey = addDaysToDateKey(startLocal.dateKey, -startLocal.weekday);
    let weekOffset = 0;
    if (!hasCount && rangeStartKey > week0SundayKey) {
      const diffDays = daysBetweenDateKeys(week0SundayKey, rangeStartKey);
      if (diffDays > 0) {
        weekOffset = Math.max(0, Math.floor(diffDays / (interval * 7)) - 1);
      }
    }
    let safety = 0;
    while (safety++ < 1500) {
      const weekSundayKey = addDaysToDateKey(week0SundayKey, weekOffset * interval * 7);
      const weekSundayMs = toUtcOccurrence(weekSundayKey);
      if (weekSundayMs > untilMs + 8 * 86_400_000) break;
      for (const wd of targetWeekdays) {
        const occDateKey = addDaysToDateKey(weekSundayKey, wd);
        const occ = toUtcOccurrence(occDateKey);
        if (occ < startMs) continue;
        if (occ > untilMs) return results;
        if (!pushIfInRange(occ)) return results;
      }
      weekOffset += 1;
    }
    return results;
  }

  if (freq === "MONTHLY" || freq === "YEARLY") {
    const stepMonths = freq === "MONTHLY" ? interval : interval * 12;
    const baseMonthIndex = startLocal.year * 12 + (startLocal.month - 1);
    let idx = 0;
    if (!hasCount) {
      const rsParts = parseDateKey(rangeStartKey);
      if (rsParts) {
        const targetMonthIndex = rsParts.year * 12 + (rsParts.month - 1);
        if (targetMonthIndex > baseMonthIndex) {
          idx = Math.max(0, Math.floor((targetMonthIndex - baseMonthIndex) / stepMonths) - 1);
        }
      }
    }
    let safety = 0;
    while (safety++ < 1200) {
      const totalMonths = baseMonthIndex + idx * stepMonths;
      const year = Math.floor(totalMonths / 12);
      const month = (totalMonths % 12) + 1;
      const daysInMonth = daysInCalendarMonth(year, month);

      let candidateDays: number[];
      if (freq === "MONTHLY" && byDaySpecs && byDaySpecs.length) {
        candidateDays = daysMatchingByDayInMonth(year, month, byDaySpecs);
      } else {
        // RFC 5545: skip months that don't have the starting day (e.g. Feb 31) instead of rolling over.
        candidateDays = startLocal.day <= daysInMonth ? [startLocal.day] : [];
      }

      for (const day of candidateDays) {
        const occ = toUtcOccurrence(formatDateKey(year, month, day));
        if (occ < startMs) continue;
        if (occ > untilMs) return results;
        if (!pushIfInRange(occ)) return results;
      }

      // Guard exit if a skipped month (like Feb 29/31) already passed untilMs.
      const monthStartMs = zonedWallTimeToUtc(year, month, 1, 0, 0, eventTimeZone).getTime();
      if (monthStartMs > untilMs) break;
      idx += 1;
    }
    return results;
  }

  return results;
}

/** Split an ICS content line into property/params and value, ignoring `:` inside double quotes. */
function splitIcsContentLine(line: string): { left: string; value: string } | null {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ":" && !inQuotes) {
      if (i === 0) return null;
      return { left: line.slice(0, i), value: line.slice(i + 1) };
    }
  }
  return null;
}

/** Split property parameters on `;` while respecting double-quoted parameter values. */
function splitIcsParams(left: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < left.length; i++) {
    const ch = left[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ";" && !inQuotes) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

/**
 * Parse an RFC 5545 iCal (.ics) string into busy intervals overlapping [rangeStart, rangeEnd].
 * Skips cancelled and transparent ("Free") events.
 */
export function parseIcsBusyIntervals(
  icsText: string,
  rangeStart: Date,
  rangeEnd: Date,
  defaultTimeZone: string,
  sourceLabel?: string,
): BusyInterval[] {
  // Unfold RFC 5545 folded lines (CRLF/LF followed by a single space or tab).
  const unfolded = icsText.replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);

  const intervals: BusyInterval[] = [];
  let inEvent = false;
  let dtStart: { date: Date; allDay: boolean; timeZone: string } | null = null;
  let dtEnd: { date: Date; allDay: boolean; timeZone: string } | null = null;
  let durationMs: number | null = null;
  let summary: string | undefined;
  let status: string | undefined;
  let transp: string | undefined;
  let rrule: string | undefined;
  let exdates: Set<number> = new Set();

  const flushEvent = () => {
    if (!dtStart) return;
    if (status?.toUpperCase() === "CANCELLED") return;
    if (transp?.toUpperCase() === "TRANSPARENT") return;

    const computedDurationMs =
      dtEnd && dtEnd.date.getTime() > dtStart.date.getTime()
        ? dtEnd.date.getTime() - dtStart.date.getTime()
        : durationMs ?? (dtStart.allDay ? 86_400_000 : 3_600_000);

    if (rrule) {
      const occs = expandRruleOccurrences({
        start: dtStart.date,
        eventTimeZone: dtStart.timeZone,
        durationMs: computedDurationMs,
        rruleRaw: rrule,
        exdateStarts: exdates,
        rangeStart,
        rangeEnd,
        defaultTimeZone,
      });
      for (const occ of occs) {
        intervals.push({
          start: occ.start,
          end: occ.end,
          summary,
          source: sourceLabel,
          allDay: dtStart.allDay,
        });
      }
      return;
    }

    const end = new Date(dtStart.date.getTime() + computedDurationMs);
    if (end.getTime() > rangeStart.getTime() && dtStart.date.getTime() < rangeEnd.getTime()) {
      intervals.push({
        start: dtStart.date,
        end,
        summary,
        source: sourceLabel,
        allDay: dtStart.allDay,
      });
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      dtStart = null;
      dtEnd = null;
      durationMs = null;
      summary = undefined;
      status = undefined;
      transp = undefined;
      rrule = undefined;
      exdates = new Set();
      continue;
    }
    if (line === "END:VEVENT") {
      if (inEvent) flushEvent();
      inEvent = false;
      continue;
    }
    if (!inEvent) continue;

    const split = splitIcsContentLine(line);
    if (!split) continue;
    const { left, value } = split;
    const [rawProp, ...paramParts] = splitIcsParams(left);
    const prop = (rawProp ?? "").toUpperCase();
    const params: Record<string, string> = {};
    for (const p of paramParts) {
      const eqIdx = p.indexOf("=");
      if (eqIdx > 0) {
        params[p.slice(0, eqIdx).toUpperCase()] = p.slice(eqIdx + 1);
      }
    }

    switch (prop) {
      case "DTSTART":
        dtStart = parseIcsDateValue(value, params, defaultTimeZone);
        break;
      case "DTEND":
        dtEnd = parseIcsDateValue(value, params, defaultTimeZone);
        break;
      case "DURATION":
        durationMs = parseIcsDurationMs(value);
        break;
      case "SUMMARY":
        summary = value
          .replaceAll("\\n", " ")
          .replaceAll("\\,", ",")
          .replaceAll("\\;", ";")
          .replaceAll("\\\\", "\\")
          .slice(0, 120);
        break;
      case "STATUS":
        status = value;
        break;
      case "TRANSP":
        transp = value;
        break;
      case "RRULE":
        rrule = value;
        break;
      case "EXDATE":
        for (const item of value.split(",")) {
          const parsed = parseIcsDateValue(item, params, defaultTimeZone);
          if (parsed) exdates.add(parsed.date.getTime());
        }
        break;
    }
  }

  return intervals;
}
