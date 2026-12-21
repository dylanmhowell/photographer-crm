import type { APIRoute } from "astro";
import { and, eq, ne } from "drizzle-orm";
import { bookingTypes, packages } from "../../../../db/schema";
import { parseBookingTypeFormData } from "../../../../lib/booking-type-form";
import { requirePhotographer } from "../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const id = context.params.id!;
  const safeId = encodeURIComponent(id);

  const existing = await db.query.bookingTypes.findFirst({
    where: and(eq(bookingTypes.id, id), eq(bookingTypes.workspaceId, workspace.id)),
  });
  if (!existing) {
    return context.redirect("/app/scheduling");
  }

  const form = await context.request.formData();
  const action = String(form.get("_action") ?? "save");

  if (action === "delete") {
    await db
      .delete(bookingTypes)
      .where(and(eq(bookingTypes.id, id), eq(bookingTypes.workspaceId, workspace.id)));
    return context.redirect("/app/scheduling?notice=booking_type_deleted");
  }

  if (action === "toggle") {
    await db
      .update(bookingTypes)
      .set({ active: !existing.active, updatedAt: new Date() })
      .where(and(eq(bookingTypes.id, id), eq(bookingTypes.workspaceId, workspace.id)));
    return context.redirect("/app/scheduling?notice=booking_type_toggled");
  }

  const parsed = parseBookingTypeFormData(form);
  if (!parsed.ok) {
    return context.redirect(
      `/app/scheduling/types/${safeId}?notice=booking_type_invalid`,
    );
  }
  const d = parsed.data;

  const duplicate = await db.query.bookingTypes.findFirst({
    where: and(
      eq(bookingTypes.workspaceId, workspace.id),
      eq(bookingTypes.slug, d.slug),
      ne(bookingTypes.id, id),
    ),
    columns: { id: true },
  });
  if (duplicate) {
    return context.redirect(
      `/app/scheduling/types/${safeId}?notice=booking_type_slug_taken`,
    );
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

  await db
    .update(bookingTypes)
    .set({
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
      updatedAt: new Date(),
    })
    .where(and(eq(bookingTypes.id, id), eq(bookingTypes.workspaceId, workspace.id)));

  return context.redirect("/app/scheduling?notice=booking_type_saved");
};
