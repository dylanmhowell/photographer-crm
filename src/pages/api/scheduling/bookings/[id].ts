import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { bookings } from "../../../../db/schema";
import { brandedPortalLink, resolveBrand, wrapBrandedEmailHtml } from "../../../../lib/brand";
import { sendEmail } from "../../../../lib/email";
import {
  createGoogleCalendarEvent,
  deleteGoogleCalendarEvent,
  getWorkspaceGoogleAccessToken,
} from "../../../../lib/google-calendar";
import { buildIcsInvite } from "../../../../lib/ical";
import { createJobFromPackage } from "../../../../lib/jobs";
import { requirePhotographer } from "../../../../lib/request";
import { escapeHtml } from "../../../../lib/security";
import {
  formatDateHeadingInTz,
  formatFullDateTimeInTz,
  parseClockTime,
  parseDateKey,
  zonedWallTimeToUtc,
} from "../../../../lib/solar";
import { resolveStudioName } from "../../../../lib/studio";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const bookingId = context.params.id!;
  const booking = await db.query.bookings.findFirst({
    where: and(eq(bookings.id, bookingId), eq(bookings.workspaceId, workspace.id)),
    with: { bookingType: true },
  });

  if (!booking) {
    return context.redirect("/app/scheduling?notice=booking_not_found");
  }

  const form = await context.request.formData();
  const action = String(form.get("_action") ?? "");

  if (action === "cancel") {
    if (booking.googleEventId && workspace.googleCalendarRefreshTokenEnc) {
      const accessToken = await getWorkspaceGoogleAccessToken(workspace, env);
      if (accessToken) {
        await deleteGoogleCalendarEvent(
          accessToken,
          workspace.googleCalendarWriteId || "primary",
          booking.googleEventId,
        );
      }
    }

    await db
      .update(bookings)
      .set({ status: "cancelled", googleEventId: null, updatedAt: new Date() })
      .where(and(eq(bookings.id, booking.id), eq(bookings.workspaceId, workspace.id)));

    return context.redirect("/app/scheduling?notice=booking_cancelled");
  }

  if (action === "confirm") {
    if (booking.status !== "requested") {
      return context.redirect("/app/scheduling?notice=booking_confirmed");
    }
    const timeZone = workspace.timezone || "America/Denver";
    let startsAt = booking.startsAt;
    let endsAt = booking.endsAt;

    const dateKey = String(form.get("confirmDate") ?? "").trim();
    const startClock = String(form.get("confirmTime") ?? "").trim();
    const durationMin =
      booking.bookingType?.durationMinutes ??
      Math.max(15, Math.round((booking.endsAt.getTime() - booking.startsAt.getTime()) / 60_000));

    if (dateKey && startClock) {
      const parsedDate = parseDateKey(dateKey);
      const parsedClock = parseClockTime(startClock);
      if (parsedDate && parsedClock) {
        startsAt = zonedWallTimeToUtc(
          parsedDate.year,
          parsedDate.month,
          parsedDate.day,
          parsedClock.hour,
          parsedClock.minute,
          timeZone,
        );
        endsAt = new Date(startsAt.getTime() + durationMin * 60_000);
      }
    }

    const studioName = resolveStudioName(workspace);
    const brand = resolveBrand(workspace);
    const title = booking.bookingType
      ? `${booking.bookingType.name} — ${booking.clientName}`
      : `Booking — ${booking.clientName}`;

    // Auto-create portrait job if linked to a package and no job exists yet.
    let jobId = booking.jobId;
    let portalUrl: string | null = null;
    if (!jobId && booking.bookingType?.packageId) {
      try {
        const created = await createJobFromPackage(db, {
          workspaceId: workspace.id,
          packageId: booking.bookingType.packageId,
          existingClientId: booking.clientId ?? undefined,
          clientName: booking.clientName,
          clientEmail: booking.clientEmail,
          phone: booking.clientPhone ?? undefined,
          eventDate: startsAt,
          title,
          notes: booking.notes ?? undefined,
        });
        jobId = created.jobId;
        portalUrl = new URL(
          `/c/${encodeURIComponent(created.clientToken)}`,
          env.APP_URL,
        ).toString();
      } catch (err) {
        console.error("Failed to create linked job on confirm", err);
      }
    }

    let googleEventId = booking.googleEventId;
    if (!googleEventId && workspace.googleCalendarRefreshTokenEnc) {
      const accessToken = await getWorkspaceGoogleAccessToken(workspace, env);
      if (accessToken) {
        googleEventId = await createGoogleCalendarEvent(
          accessToken,
          workspace.googleCalendarWriteId || "primary",
          {
            summary: title,
            description: booking.notes ?? undefined,
            location: booking.bookingType?.locationText ?? undefined,
            startsAt,
            endsAt,
            attendeeEmail: booking.clientEmail,
            attendeeName: booking.clientName,
          },
        );
      }
    }

    await db
      .update(bookings)
      .set({
        status: "confirmed",
        startsAt,
        endsAt,
        jobId,
        googleEventId,
        updatedAt: new Date(),
      })
      .where(and(eq(bookings.id, booking.id), eq(bookings.workspaceId, workspace.id)));

    const ics = buildIcsInvite({
      uid: booking.id,
      title,
      description: booking.notes,
      location: booking.bookingType?.locationText,
      startsAt,
      endsAt,
      organizerName: studioName,
      organizerEmail: workspace.contactEmail,
      attendeeName: booking.clientName,
      attendeeEmail: booking.clientEmail,
    });
    const icsDownloadUrl = new URL(
      `/api/book/ics/${encodeURIComponent(booking.cancelToken)}`,
      env.APP_URL,
    ).toString();

    const whenLabel = formatFullDateTimeInTz(startsAt, timeZone);
    try {
      await sendEmail(db, env, {
        workspaceId: workspace.id,
        jobId: jobId ?? undefined,
        kind: "booking_confirmation",
        to: booking.clientEmail,
        replyTo: workspace.contactEmail,
        subject: `Confirmed: ${booking.bookingType?.name ?? "Booking"} with ${studioName} (${formatDateHeadingInTz(startsAt, timeZone)})`,
        html: wrapBrandedEmailHtml({
          brand,
          studioName,
          studioInfo: workspace,
          bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(booking.clientName)},</p>
<p style="margin:0 0 12px;">Your requested <strong>${escapeHtml(booking.bookingType?.name ?? "appointment")}</strong> has been confirmed!</p>
<div style="margin:16px 0;padding:14px 16px;border-radius:10px;border:1px solid #e7e5e4;background:#ffffff;">
  <p style="margin:0 0 4px;font-weight:600;color:#1c1917;">${escapeHtml(whenLabel)} (${escapeHtml(timeZone)})</p>
  ${booking.bookingType?.locationText ? `<p style="margin:0;font-size:14px;color:#57534e;">${escapeHtml(booking.bookingType.locationText)}</p>` : ""}
</div>
${portalUrl ? brandedPortalLink(portalUrl, "Continue to contract & payment", brand.accentColor) : ""}
<p style="margin:16px 0 0;font-size:13px;color:#57534e;">A calendar invite is attached, or <a href="${escapeHtml(icsDownloadUrl)}" style="color:${brand.accentColor};">download the .ics file</a>.</p>`,
        }),
        attachments: [
          {
            filename: "booking.ics",
            content: ics,
            contentType: "text/calendar; method=REQUEST",
          },
        ],
      });
    } catch (err) {
      console.error("Failed to send booking confirmation email", err);
    }

    return context.redirect("/app/scheduling?notice=booking_confirmed");
  }

  return context.redirect("/app/scheduling");
};
