import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { bookingTypes, packages } from "../../../../db/schema";
import { parseBookingTypeFormData } from "../../../../lib/booking-type-form";
import { createId } from "../../../../lib/id";
import { requirePhotographer } from "../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const form = await context.request.formData();
  const parsed = parseBookingTypeFormData(form);
  if (!parsed.ok) {
    return context.redirect("/app/scheduling/types/new?notice=booking_type_invalid");
  }
  const d = parsed.data;

  const duplicate = await db.query.bookingTypes.findFirst({
    where: and(
      eq(bookingTypes.workspaceId, workspace.id),
      eq(bookingTypes.slug, d.slug),
    ),
    columns: { id: true },
  });
  if (duplicate) {
    return context.redirect("/app/scheduling/types/new?notice=booking_type_slug_taken");
  }

  let validatedPackageId: string | null = null;
  if (d.packageId) {
    const pkg = await db.query.packages.findFirst({
      where: and(
        eq(packages.id, d.packageId),
        eq(packages.workspaceId, workspace.id),
      ),
      columns: { id: true },
    });
    validatedPackageId = pkg?.id ?? null;
  }

  const id = createId();
  await db.insert(bookingTypes).values({
    id,
    workspaceId: workspace.id,
    name: d.name,
    slug: d.slug,
    kind: d.kind,
    description: d.description,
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
    weeklySchedule: d.weeklySchedule,
    packageId: validatedPackageId,
    locationText: d.locationText,
    active: d.active,
  });

  return context.redirect("/app/scheduling?notice=booking_type_created");
};
