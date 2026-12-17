import type { APIRoute } from "astro";
import { completePayment } from "../../../../../lib/complete-payment";
import { getJobByClientToken } from "../../../../../lib/jobs";
import { capturePayPalOrder } from "../../../../../lib/paypal";
import { getAppContext } from "../../../../../lib/request";

export const GET: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);
  const token = context.params.token!;
  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });

  const paymentId = context.url.searchParams.get("paymentId");
  const orderId = context.url.searchParams.get("token"); // PayPal returns token=ORDER_ID
  if (!paymentId || !orderId) {
    return context.redirect(`/c/${token}?notice=Missing%20PayPal%20return%20params`);
  }

  try {
    const captured = await capturePayPalOrder(env, orderId);
    const captureId =
      captured.purchase_units?.[0]?.payments?.captures?.[0]?.id ?? captured.id;

    await completePayment(db, {
      paymentId,
      providerOrderId: orderId,
      providerCaptureId: captureId,
    });

    return context.redirect(`/c/${token}?notice=Payment%20received%20—%20thank%20you!`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Capture failed";
    return context.redirect(`/c/${token}?notice=${encodeURIComponent(message)}`);
  }
};
