import { utcToZonedParts } from "./solar";

export type CalendarJob = {
  id: string;
  title: string;
  status: string;
  eventDate: Date;
  client: { name: string };
};

export type DayCell = {
  day: number | null;
  /** YYYY-MM-DD in workspace display (UTC month grid) */
  dateKey: string | null;
};

export type MonthGrid = {
  year: number;
  month: number; // 0-11
  label: string;
  shortLabel: string;
  cells: DayCell[];
};

export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function parseMonthParam(raw: string | null): Date {
  const m = raw?.trim().match(/^(\d{4})-(\d{2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12) {
      return new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
    }
  }
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
}

export function addMonths(d: Date, count: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + count, 1, 0, 0, 0));
}

export function buildMonthGrid(cursor: Date): MonthGrid {
  const year = cursor.getUTCFullYear();
  const month = cursor.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1));
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const startWeekday = start.getUTCDay();

  const cells: DayCell[] = [
    ...Array.from({ length: startWeekday }, () => ({ day: null, dateKey: null })),
    ...Array.from({ length: daysInMonth }, (_, i) => {
      const day = i + 1;
      return {
        day,
        dateKey: `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      };
    }),
  ];

  return {
    year,
    month,
    label: start.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }),
    shortLabel: start.toLocaleDateString("en-US", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }),
    cells,
  };
}

export function rangeEndExclusive(start: Date, monthCount: number): Date {
  return addMonths(start, monthCount);
}

/** Index jobs by YYYY-MM-DD in the studio's timezone (or UTC when omitted). */
export function indexJobsByDateKey(
  jobList: CalendarJob[],
  timeZone?: string,
): Map<string, CalendarJob[]> {
  const map = new Map<string, CalendarJob[]>();
  for (const job of jobList) {
    const d = job.eventDate;
    const key = timeZone
      ? utcToZonedParts(d, timeZone).dateKey
      : `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    const list = map.get(key) ?? [];
    list.push(job);
    map.set(key, list);
  }
  return map;
}

export function dayOccupancy(jobsForDay: CalendarJob[]): "open" | "proposal" | "booked" {
  if (!jobsForDay.length) return "open";
  if (jobsForDay.some((j) => j.status === "booked" || j.status === "completed")) {
    return "booked";
  }
  return "proposal";
}
