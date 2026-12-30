import type { APIRoute } from "astro";
import { completePayment } from "../../../../lib/complete-payment";
import { getJobForWorkspace } from "../../../../lib/jobs";
import { sendPaymentReceiptEmail } from "../../../../lib/receipts";
import { requirePhotographer } from "../../../../lib/request";

/** Manual / offline PayPal confirmation while testing or for invoice payments. */
export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const safeJobId = encodeURIComponent(jobId);
  const job = await getJobForWorkspace(db, workspace.id, jobId);
  if (!job) return context.redirect("/app/jobs");
  if (job.status === "cancelled") {
    return context.redirect(`/app/jobs/${safeJobId}?notice=job_cancelled`);
  }

  const form = await context.request.formData();
  const paymentId = String(form.get("paymentId") ?? "");
  const payment = job.payments.find((p) => p.id === paymentId);
  if (!payment) {
    return context.redirect(`/app/jobs/${safeJobId}?notice=payment_not_found`);
  }

  await completePayment(db, { paymentId: payment.id });
  try {
    await sendPaymentReceiptEmail(db, env, {
      jobId: job.id,
      paymentId: payment.id,
    });
  } catch (err) {
    console.error("Failed to send payment receipt email", err);
  }
  return context.redirect(`/app/jobs/${safeJobId}?notice=marked_paid`);
};
