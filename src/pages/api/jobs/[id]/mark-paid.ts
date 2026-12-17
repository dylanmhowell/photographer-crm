import type { APIRoute } from "astro";
import { completePayment } from "../../../../lib/complete-payment";
import { getJobForWorkspace } from "../../../../lib/jobs";
import { requirePhotographer } from "../../../../lib/request";

/** Manual / offline PayPal confirmation while testing or for invoice payments. */
export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const jobId = context.params.id!;
  const job = await getJobForWorkspace(db, workspace.id, jobId);
  if (!job) return context.redirect("/app/jobs");

  const form = await context.request.formData();
  const paymentId = String(form.get("paymentId") ?? "");
  const payment = job.payments.find((p) => p.id === paymentId);
  if (!payment) {
    return context.redirect(`/app/jobs/${jobId}?notice=Payment%20not%20found`);
  }

  await completePayment(db, { paymentId });
  return context.redirect(`/app/jobs/${jobId}?notice=Marked%20paid`);
};
