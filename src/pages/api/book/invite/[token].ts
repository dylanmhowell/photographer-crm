import type { APIRoute } from "astro";
import { and, eq, isNull } from "drizzle-orm";
import { callSlotInvites } from "../../../../db/schema";
import { markInquiryCallBooked } from "../../../../lib/inquiries";
import { getAppContext } from "../../../../lib/request";
import { createBookingRecord, isSlotAvailable } from "../../../../lib/scheduling";
import { checkRateLimit, getClientIp } from "../../../../lib/security";

export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);
  const token = context.params.token!;
  const basePath = `/book/invite/${encodeURIComponent(token)}`;

  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`book:invite:${token}:${ip}`, 10, 10 * 60_000);
  if (!rate.allowed) {
    return context.redirect(`${basePath}?notice=rate_limited`);
  }

  const invite = await db.query.callSlotInvites.findFirst({
    where: eq(callSlotInvites.token, token),
    with: {
      workspace: true,
      bookingType: true,
      job: { with: { client: true } },
      inquiry: { with: { client: true } },
    },
  });

  const client =
    invite?.job?.client ??
    invite?.inquiry?.client ??
    (invite?.inquiry
      ? {
          id: null as string | null,
          name: invite.inquiry.name,
          email: invite.inquiry.email,
          phone: invite.inquiry.phone,
        }
      : null);
  if (!invite || !invite.workspace || !client) {
    return new Response("Invitation not found", { status: 404 });
  }

  if (invite.bookingId) {
    return context.redirect(basePath);
  }

  if (invite.job?.status === "cancelled") {
    return context.redirect(`${basePath}?notice=job_cancelled`);
  }

  if (invite.expiresAt && invite.expiresAt.getTime() < Date.now()) {
    return context.redirect(`${basePath}?notice=booking_slot_unavailable`);
  }

  const form = await context.request.formData();
  const slotId = String(form.get("slotId") ?? "").trim();
  const clientPhone = String(form.get("clientPhone") ?? "").trim().slice(0, 40);
  const notes = String(form.get("notes") ?? "").trim().slice(0, 1000);

  const chosen = invite.slots.find((s) => s.id === slotId);
  if (!chosen) {
    return context.redirect(`${basePath}?notice=booking_invalid`);
  }

  const startsAt = new Date(chosen.startsAt);
  const endsAt = new Date(chosen.endsAt);
  if (
    Number.isNaN(startsAt.getTime()) ||
    Number.isNaN(endsAt.getTime()) ||
    startsAt.getTime() < Date.now()
  ) {
    return context.redirect(`${basePath}?notice=booking_slot_unavailable`);
  }

  const free = await isSlotAvailable({
    db,
    env,
    workspace: invite.workspace,
    startsAt,
    endsAt,
    bookingKind: invite.bookingType?.kind ?? "call",
    bufferBeforeMinutes: invite.bookingType?.bufferBeforeMinutes ?? 0,
    bufferAfterMinutes: invite.bookingType?.bufferAfterMinutes ?? 15,
  });
  if (!free) {
    return context.redirect(`${basePath}?notice=booking_slot_unavailable`);
  }

  // Atomically claim the invite so concurrent double-submits cannot double-book.
  const [claimed] = await db
    .update(callSlotInvites)
    .set({ selectedSlotId: chosen.id })
    .where(
      and(
        eq(callSlotInvites.id, invite.id),
        isNull(callSlotInvites.bookingId),
        isNull(callSlotInvites.selectedSlotId),
      ),
    )
    .returning({ id: callSlotInvites.id });

  if (!claimed) {
    return context.redirect(basePath);
  }

  let created;
  try {
    created = await createBookingRecord({
      db,
      env,
      workspace: invite.workspace,
      bookingType: invite.bookingType,
      status: "confirmed",
      startsAt,
      endsAt,
      clientName: client.name,
      clientEmail: client.email,
      clientPhone: clientPhone || client.phone || null,
      notes: notes || null,
      jobId: invite.job?.id ?? null,
      clientId: client.id,
      titleOverride: invite.title,
    });
  } catch (err) {
    await db
      .update(callSlotInvites)
      .set({ selectedSlotId: null })
      .where(and(eq(callSlotInvites.id, invite.id), isNull(callSlotInvites.bookingId)));
    throw err;
  }

  await db
    .update(callSlotInvites)
    .set({
      selectedSlotId: chosen.id,
      bookingId: created.bookingId,
    })
    .where(eq(callSlotInvites.id, invite.id));

  if (invite.inquiryId) {
    await markInquiryCallBooked(db, invite.inquiryId);
  }

  return context.redirect(basePath);
};
