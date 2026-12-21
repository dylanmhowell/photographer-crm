import { and, eq, ne } from "drizzle-orm";
import type { Db } from "../db";
import { jobs, payments } from "../db/schema";
import { markInquiriesBookedForJob } from "./inquiries";

export async function completePayment(
  db: Db,
  opts: {
    paymentId: string;
    providerOrderId?: string;
    providerCaptureId?: string;
  },
) {
  const payment = await db.query.payments.findFirst({
    where: eq(payments.id, opts.paymentId),
    with: { job: { with: { payments: true } } },
  });
  if (!payment || !payment.job) {
    throw new Error("Payment not found");
  }
  if (payment.status === "completed") {
    return payment.job;
  }

  const now = new Date();
  const [updated] = await db
    .update(payments)
    .set({
      status: "completed",
      paidAt: now,
      providerOrderId: opts.providerOrderId ?? payment.providerOrderId,
      providerCaptureId: opts.providerCaptureId ?? payment.providerCaptureId,
      updatedAt: now,
    })
    .where(and(eq(payments.id, payment.id), ne(payments.status, "completed")))
    .returning();

  if (!updated) {
    return payment.job;
  }

  // Booking or retainer payment reserves the date.
  const booksDate = payment.kind === "booking" || payment.kind === "retainer";
  if (
    booksDate &&
    payment.job.status !== "cancelled" &&
    payment.job.status !== "completed"
  ) {
    await db
      .update(jobs)
      .set({
        status: "booked",
        updatedAt: now,
      })
      .where(
        and(
          eq(jobs.id, payment.jobId),
          ne(jobs.status, "cancelled"),
          ne(jobs.status, "completed"),
        ),
      );
    await markInquiriesBookedForJob(db, payment.jobId);
  }

  return payment.job;
}
