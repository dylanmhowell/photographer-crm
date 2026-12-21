import { isValidTimeZone } from "./security";
import { zonedWallTimeToUtc } from "./solar";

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
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Simple CRM//Scheduling//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    `UID:${opts.uid}@simple-crm`,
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
    const cn = opts.organizerName
      ? `;CN=${escapeIcsText(opts.organizerName)}`
      : "";
    lines.push(`ORGANIZER${cn}:mailto:${opts.organizerEmail}`);
  }
  if (opts.attendeeEmail) {
    const cn = opts.attendeeName
      ? `;CN=${escapeIcsText(opts.attendeeName)}`
      : "";
    lines.push(
      `ATTENDEE${cn};ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED:mailto:${opts.attendeeEmail}`,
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
): { date: Date; allDay: boolean } | null {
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

function expandRruleOccurrences(opts: {
  start: Date;
  durationMs: number;
  rruleRaw: string;
  exdateStarts: Set<number>;
  rangeStart: Date;
  rangeEnd: Date;
  defaultTimeZone: string;
}): { start: Date; end: Date }[] {
  const { start, durationMs, rruleRaw, exdateStarts, rangeStart, rangeEnd, defaultTimeZone } =
    opts;
  const parts: Record<string, string> = {};
  for (const segment of rruleRaw.split(";")) {
    const eqIdx = segment.indexOf("=");
    if (eqIdx <= 0) continue;
    parts[segment.slice(0, eqIdx).toUpperCase()] = segment.slice(eqIdx + 1);
  }

  const freq = parts.FREQ;
  if (!freq) return [];
  const interval = Math.max(1, Number(parts.INTERVAL ?? 1) || 1);
  const count = parts.COUNT ? Math.min(2000, Math.max(1, Number(parts.COUNT) || 1)) : 2000;
  let untilMs = rangeEnd.getTime();
  if (parts.UNTIL) {
    const parsedUntil = parseIcsDateValue(parts.UNTIL, {}, defaultTimeZone);
    if (parsedUntil) {
      untilMs = Math.min(untilMs, parsedUntil.date.getTime());
    }
  }

  const byDays = parts.BYDAY
    ? parts.BYDAY.split(",")
        .map((d) => RRULE_WEEKDAY[d.slice(-2).toUpperCase()])
        .filter((n): n is number => n !== undefined)
    : null;

  const results: { start: Date; end: Date }[] = [];
  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  let produced = 0;

  const pushIfInRange = (occStartMs: number) => {
    produced += 1;
    if (occStartMs > untilMs) return false;
    if (exdateStarts.has(occStartMs)) return true;
    const occEndMs = occStartMs + durationMs;
    if (occEndMs > rangeStartMs && occStartMs < rangeEndMs) {
      results.push({ start: new Date(occStartMs), end: new Date(occEndMs) });
    }
    return produced < count;
  };

  if (freq === "DAILY") {
    const stepMs = interval * 86_400_000;
    let cur = start.getTime();
    let safety = 0;
    while (cur <= untilMs && safety++ < 4000) {
      if (!pushIfInRange(cur)) break;
      cur += stepMs;
    }
    return results;
  }

  if (freq === "WEEKLY") {
    const targetWeekdays =
      byDays && byDays.length ? [...new Set(byDays)].sort((a, b) => a - b) : [start.getUTCDay()];
    // Align to Sunday of the starting week
    const startWeekday = start.getUTCDay();
    const week0SundayMs = start.getTime() - startWeekday * 86_400_000;
    let weekOffset = 0;
    let safety = 0;
    while (safety++ < 600) {
      const weekBase = week0SundayMs + weekOffset * interval * 7 * 86_400_000;
      if (weekBase > untilMs + 7 * 86_400_000) break;
      for (const wd of targetWeekdays) {
        const occ = weekBase + wd * 86_400_000;
        if (occ < start.getTime()) continue;
        if (occ > untilMs) return results;
        if (!pushIfInRange(occ)) return results;
      }
      weekOffset += 1;
    }
    return results;
  }

  if (freq === "MONTHLY" || freq === "YEARLY") {
    const stepMonths = freq === "MONTHLY" ? interval : interval * 12;
    let idx = 0;
    while (idx < 600) {
      const d = new Date(start.getTime());
      d.setUTCMonth(d.getUTCMonth() + idx * stepMonths);
      const occ = d.getTime();
      if (occ > untilMs) break;
      if (!pushIfInRange(occ)) break;
      idx += 1;
    }
    return results;
  }

  return results;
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
  let dtStart: { date: Date; allDay: boolean } | null = null;
  let dtEnd: { date: Date; allDay: boolean } | null = null;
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

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const left = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);
    const [rawProp, ...paramParts] = left.split(";");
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
