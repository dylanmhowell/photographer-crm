import { z } from "zod";
import type { DayAvailabilityRule, WeeklyAvailability } from "../db/schema";
import { slugifyBookingType } from "./scheduling";
import { DAY_KEYS, parseClockTime } from "./solar";

export type ParsedBookingTypeForm = {
  name: string;
  slug: string;
  kind: "call" | "portrait" | "other";
  description: string | null;
  durationMinutes: number;
  slotIntervalMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeHours: number;
  maxAdvanceDays: number;
  scheduleMode: "fixed" | "sunset";
  sunsetOffsetStartMinutes: number;
  sunsetOffsetEndMinutes: number;
  sunsetRoundMinutes: number;
  weeklySchedule: WeeklyAvailability;
  packageId: string | null;
  locationText: string | null;
  active: boolean;
};

const baseSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().max(60),
  kind: z.enum(["call", "portrait", "other"]),
  description: z.string().trim().max(2000),
  durationMinutes: z.coerce.number().int().min(10).max(480),
  slotIntervalMinutes: z.coerce.number().int().min(5).max(120),
  bufferBeforeMinutes: z.coerce.number().int().min(0).max(240),
  bufferAfterMinutes: z.coerce.number().int().min(0).max(240),
  minNoticeHours: z.coerce.number().int().min(0).max(720),
  maxAdvanceDays: z.coerce.number().int().min(1).max(365),
  scheduleMode: z.enum(["fixed", "sunset"]),
  sunsetOffsetStartMinutes: z.coerce.number().int().min(15).max(300),
  sunsetOffsetEndMinutes: z.coerce.number().int().min(0).max(240),
  sunsetRoundMinutes: z.coerce.number().int().min(5).max(60),
  packageId: z.string().trim().max(64),
  locationText: z.string().trim().max(300),
  active: z.boolean(),
});

export function parseBookingTypeFormData(
  form: FormData,
): { ok: true; data: ParsedBookingTypeForm } | { ok: false } {
  const parsed = baseSchema.safeParse({
    name: String(form.get("name") ?? ""),
    slug: String(form.get("slug") ?? ""),
    kind: String(form.get("kind") ?? "call"),
    description: String(form.get("description") ?? ""),
    durationMinutes: form.get("durationMinutes") ?? "30",
    slotIntervalMinutes: form.get("slotIntervalMinutes") ?? "30",
    bufferBeforeMinutes: form.get("bufferBeforeMinutes") ?? "0",
    bufferAfterMinutes: form.get("bufferAfterMinutes") ?? "15",
    minNoticeHours: form.get("minNoticeHours") ?? "12",
    maxAdvanceDays: form.get("maxAdvanceDays") ?? "60",
    scheduleMode: String(form.get("scheduleMode") ?? "fixed"),
    sunsetOffsetStartMinutes: form.get("sunsetOffsetStartMinutes") ?? "90",
    sunsetOffsetEndMinutes: form.get("sunsetOffsetEndMinutes") ?? "0",
    sunsetRoundMinutes: form.get("sunsetRoundMinutes") ?? "15",
    packageId: String(form.get("packageId") ?? ""),
    locationText: String(form.get("locationText") ?? ""),
    active: form.get("active") !== "off" && form.get("active") !== "false",
  });

  if (!parsed.success) return { ok: false };
  const d = parsed.data;

  if (d.sunsetOffsetEndMinutes >= d.sunsetOffsetStartMinutes) {
    return { ok: false };
  }

  const weekly = {} as WeeklyAvailability;
  for (const day of DAY_KEYS) {
    const mode = String(form.get(`day_${day}_mode`) ?? "unavailable");
    if (mode === "unavailable") {
      weekly[day] = { mode: "unavailable" };
    } else if (mode === "by_request") {
      const note = String(form.get(`day_${day}_note`) ?? "").trim().slice(0, 160);
      weekly[day] = note ? { mode: "by_request", note } : { mode: "by_request" };
    } else if (mode === "available") {
      if (d.scheduleMode === "sunset") {
        weekly[day] = { mode: "sunset" };
      } else {
        const startTime = String(form.get(`day_${day}_start`) ?? "17:30").trim();
        const endTime = String(form.get(`day_${day}_end`) ?? "19:30").trim();
        const ps = parseClockTime(startTime);
        const pe = parseClockTime(endTime);
        if (!ps || !pe) return { ok: false };
        if (pe.hour * 60 + pe.minute <= ps.hour * 60 + ps.minute) {
          return { ok: false };
        }
        const normalizedStart = `${String(ps.hour).padStart(2, "0")}:${String(ps.minute).padStart(2, "0")}`;
        const normalizedEnd = `${String(pe.hour).padStart(2, "0")}:${String(pe.minute).padStart(2, "0")}`;
        weekly[day] = {
          mode: "fixed",
          startTime: normalizedStart,
          endTime: normalizedEnd,
        } satisfies DayAvailabilityRule;
      }
    } else {
      return { ok: false };
    }
  }

  return {
    ok: true,
    data: {
      name: d.name,
      slug: slugifyBookingType(d.slug || d.name),
      kind: d.kind,
      description: d.description || null,
      durationMinutes: d.durationMinutes,
      slotIntervalMinutes: d.slotIntervalMinutes,
      bufferBeforeMinutes: d.bufferBeforeMinutes,
      bufferAfterMinutes: d.bufferAfterMinutes,
      minNoticeHours: d.minNoticeHours,
      maxAdvanceDays: d.maxAdvanceDays,
      scheduleMode: d.scheduleMode,
      sunsetOffsetStartMinutes: d.sunsetOffsetStartMinutes,
      sunsetOffsetEndMinutes: d.sunsetOffsetEndMinutes,
      sunsetRoundMinutes: d.sunsetRoundMinutes,
      weeklySchedule: weekly,
      packageId: d.packageId || null,
      locationText: d.locationText || null,
      active: d.active,
    },
  };
}
