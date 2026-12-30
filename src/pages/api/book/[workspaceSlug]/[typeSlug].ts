import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { bookingTypes, workspaces } from "../../../../db/schema";
import { getAppContext } from "../../../../lib/request";
import {
  computeAvailability,
  createBookingRecord,
  isSlotAvailable,
} from "../../../../lib/scheduling";
import { checkEdgeRateLimit, getClientIp } from "../../../../lib/security";
import { parseDateKey, zonedWallTimeToUtc } from "../../../../lib/solar";
import { verifyTurnstileToken } from "../../../../lib/turnstile";

const bookingFormSchema = z.object({
  mode: z.enum(["slot", "request"]),
  startsAtIso: z.string().trim().max(64).optional(),
  requestDateKey: z.string().trim().max(16).optional(),
  preferredTime: z.string().trim().max(120).optional(),
  clientName: z.string().trim().min(1).max(120),
  clientEmail: z.string().trim().max(254).pipe(z.email()),
  clientPhone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const POST: APIRoute = async (context) => {
  const { db, env, kv } = await getAppContext(context);
  const workspaceSlug = context.params.workspaceSlug!;
  const typeSlug = context.params.typeSlug!;
  const basePath = `/book/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(typeSlug)}`;

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(kv, `book:${workspaceSlug}:${ip}`, 12, 10 * 60_000);
  if (!rate.allowed) {
    return context.redirect(`${basePath}?notice=rate_limited`);
  }

  const workspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.slug, workspaceSlug),
  });
  if (!workspace) {
    return new Response("Booking page not found", { status: 404 });
  }

  const bookingType = await db.query.bookingTypes.findFirst({
    where: and(
      eq(bookingTypes.workspaceId, workspace.id),
      eq(bookingTypes.slug, typeSlug),
      eq(bookingTypes.active, true),
    ),
  });
  if (!bookingType) {
    return new Response("Booking type not found", { status: 404 });
  }

  const form = await context.request.formData();

  const turnstile = await verifyTurnstileToken(
    env,
    String(form.get("cf-turnstile-response") ?? ""),
    ip,
  );
  if (!turnstile.ok) {
    return context.redirect(`${basePath}?notice=turnstile_failed`);
  }

  const parsed = bookingFormSchema.safeParse({
    mode: String(form.get("mode") ?? "slot"),
    startsAtIso: String(form.get("startsAtIso") ?? ""),
    requestDateKey: String(form.get("requestDateKey") ?? ""),
    preferredTime: String(form.get("preferredTime") ?? ""),
    clientName: String(form.get("clientName") ?? ""),
    clientEmail: String(form.get("clientEmail") ?? ""),
    clientPhone: String(form.get("clientPhone") ?? ""),
    notes: String(form.get("notes") ?? ""),
  });

  if (!parsed.success) {
    return context.redirect(`${basePath}?notice=booking_invalid`);
  }

  const d = parsed.data;
  const timeZone = workspace.timezone || "America/Denver";

  if (d.mode === "request") {
    const parsedDate = d.requestDateKey ? parseDateKey(d.requestDateKey) : null;
    if (!parsedDate) {
      return context.redirect(`${basePath}?notice=booking_invalid`);
    }

    // Verify that the requested day is actually a "by_request" day.
    const avail = await computeAvailability({
      db,
      env,
      workspace,
      bookingType,
      startDateKey: d.requestDateKey,
      days: 1,
    });
    const day = avail.days[0];
    if (!day || day.mode !== "by_request") {
      return context.redirect(`${basePath}?notice=booking_slot_unavailable`);
    }

    const startsAt = zonedWallTimeToUtc(
      parsedDate.year,
      parsedDate.month,
      parsedDate.day,
      12,
      0,
      timeZone,
    );
    const endsAt = new Date(startsAt.getTime() + bookingType.durationMinutes * 60_000);

    const created = await createBookingRecord({
      db,
      env,
      workspace,
      bookingType,
      status: "requested",
      startsAt,
      endsAt,
      clientName: d.clientName,
      clientEmail: d.clientEmail.toLowerCase(),
      clientPhone: d.clientPhone || null,
      notes: d.notes || null,
      requestedDateLabel: d.preferredTime || "Flexible",
    });

    return context.redirect(
      `${basePath}?confirmed=${encodeURIComponent(created.cancelToken)}`,
    );
  }

  // Instant slot booking
  if (!d.startsAtIso) {
    return context.redirect(`${basePath}?notice=booking_invalid`);
  }
  const startsAt = new Date(d.startsAtIso);
  if (Number.isNaN(startsAt.getTime())) {
    return context.redirect(`${basePath}?notice=booking_invalid`);
  }

  // Recompute availability for that exact date to ensure the submitted slot
  // matches a real open rule AND is not busy on Google Calendar or in CRM.
  const dateKey = startsAt
    .toLocaleDateString("en-CA", { timeZone })
    .slice(0, 10);
  const avail = await computeAvailability({
    db,
    env,
    workspace,
    bookingType,
    startDateKey: dateKey,
    days: 1,
  });
  const matchingSlot = avail.days[0]?.slots.find(
    (s) => new Date(s.startsAtIso).getTime() === startsAt.getTime(),
  );
  if (!matchingSlot) {
    return context.redirect(`${basePath}?notice=booking_slot_unavailable`);
  }

  const endsAt = new Date(matchingSlot.endsAtIso);
  // External calendars were just checked by computeAvailability; re-check DB conflicts right before insert.
  const stillFree = await isSlotAvailable({
    db,
    env,
    workspace,
    startsAt,
    endsAt,
    bookingKind: bookingType.kind,
    bufferBeforeMinutes: bookingType.bufferBeforeMinutes,
    bufferAfterMinutes: bookingType.bufferAfterMinutes,
    skipExternal: true,
  });
  if (!stillFree) {
    return context.redirect(`${basePath}?notice=booking_slot_unavailable`);
  }

  const created = await createBookingRecord({
    db,
    env,
    workspace,
    bookingType,
    status: "confirmed",
    startsAt,
    endsAt,
    clientName: d.clientName,
    clientEmail: d.clientEmail.toLowerCase(),
    clientPhone: d.clientPhone || null,
    notes: d.notes || null,
  });

  const redirectParams = new URLSearchParams({ confirmed: created.cancelToken });
  if (created.jobClientToken) {
    redirectParams.set("portal", created.jobClientToken);
  }
  return context.redirect(`${basePath}?${redirectParams.toString()}`);
};
