import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { bookings } from "../../../../db/schema";
import { buildIcsInvite } from "../../../../lib/ical";
import { getAppContext } from "../../../../lib/request";
import { resolveStudioName } from "../../../../lib/studio";

export const GET: APIRoute = async (context) => {
  const { db } = await getAppContext(context);
  const cancelToken = context.params.cancelToken!;

  const booking = await db.query.bookings.findFirst({
    where: eq(bookings.cancelToken, cancelToken),
    with: {
      workspace: true,
      bookingType: true,
    },
  });

  if (!booking || !booking.workspace || booking.status !== "confirmed") {
    return new Response("Calendar invite not found", { status: 404 });
  }

  const studioName = resolveStudioName(booking.workspace);
  const title = booking.bookingType
    ? `${booking.bookingType.name} — ${studioName}`
    : `Booking with ${studioName}`;

  const ics = buildIcsInvite({
    uid: booking.id,
    title,
    description: booking.bookingType?.description ?? booking.notes,
    location: booking.bookingType?.locationText,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    organizerName: studioName,
    organizerEmail: booking.workspace.contactEmail,
    attendeeName: booking.clientName,
    attendeeEmail: booking.clientEmail,
  });

  return new Response(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="booking.ics"',
      "Cache-Control": "no-store",
    },
  });
};
