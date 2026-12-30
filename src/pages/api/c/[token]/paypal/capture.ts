import type { APIRoute } from "astro";
import { completePayment } from "../../../../../lib/complete-payment";
import { sendPaymentReceiptEmail } from "../../../../../lib/receipts";
import {
  getJobByClientToken,
  isClientPortalExpired,
} from "../../../../../lib/jobs";
import {
  capturePayPalOrder,
  isValidPayPalOrderId,
} from "../../../../../lib/paypal";
import { getAppContext } from "../../../../../lib/request";
import {
  checkEdgeRateLimit,
  getClientIp,
  timingSafeEqual,
} from "../../../../../lib/security";
import {
  recordProposalEvent,
  sanitizeUserAgent,
} from "../../../../../lib/tracking";

export const GET: APIRoute = async (context) => {
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);

  const ip = getClientIp(context.request);
  const { db, env, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(
    kv,
    `portal:paypal-capture:${ip}:${token}`,
    15,
    10 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect(`/c/${safeToken}?notice=rate_limited`);
  }

  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });
  if (isClientPortalExpired(job)) return new Response("Link expired", { status: 410 });

  if (job.status === "cancelled") {
    return context.redirect(`/c/${safeToken}?notice=job_cancelled`);
  }

  const paymentId = context.url.searchParams.get("paymentId");
  const orderId = context.url.searchParams.get("token"); // PayPal returns token=ORDER_ID
  if (!paymentId || !orderId || !isValidPayPalOrderId(orderId)) {
    return context.redirect(`/c/${safeToken}?notice=payment_missing_params`);
  }

  // Strictly scope payment lookup to this job (prevents cross-job/cross-payment IDOR).
  const payment = job.payments.find((p) => p.id === paymentId);
  if (!payment) {
    return context.redirect(`/c/${safeToken}?notice=payment_not_found`);
  }
  if (payment.status === "completed") {
    return context.redirect(`/c/${safeToken}?notice=payment_received`);
  }

  // Ensure the returned PayPal order matches the exact order created for this payment.
  if (
    !payment.providerOrderId ||
    !(await timingSafeEqual(payment.providerOrderId, orderId))
  ) {
    console.warn("PayPal capture rejected: orderId mismatch", {
      jobId: job.id,
      paymentId: payment.id,
    });
    return context.redirect(`/c/${safeToken}?notice=payment_capture_failed`);
  }

  try {
    const captured = await capturePayPalOrder(env, payment.providerOrderId);

    const purchaseUnit = captured.purchase_units?.[0];
    const capture = purchaseUnit?.payments?.captures?.[0];
    const expectedValue = (payment.amountCents / 100).toFixed(2);
    const returnedCustomId = capture?.custom_id ?? purchaseUnit?.custom_id;

    const amountMatches =
      capture?.amount?.currency_code === "USD" &&
      capture?.amount?.value === expectedValue;
    const customIdMatches = !returnedCustomId || returnedCustomId === payment.id;
    const statusCompleted =
      captured.status === "COMPLETED" && capture?.status === "COMPLETED";

    if (!statusCompleted || !amountMatches || !customIdMatches || !capture?.id) {
      console.error("PayPal capture verification failed", {
        paymentId: payment.id,
        orderStatus: captured.status,
        captureStatus: capture?.status,
        expectedValue,
        capturedAmount: capture?.amount,
        customIdMatches,
      });
      return context.redirect(`/c/${safeToken}?notice=payment_capture_failed`);
    }

    await completePayment(db, {
      paymentId: payment.id,
      providerOrderId: payment.providerOrderId,
      providerCaptureId: capture.id,
    });

    try {
      await sendPaymentReceiptEmail(db, env, {
        jobId: job.id,
        paymentId: payment.id,
      });
    } catch (err) {
      console.error("Failed to send payment receipt email", err);
    }

    try {
      await recordProposalEvent(db, {
        workspaceId: job.workspaceId,
        jobId: job.id,
        type: "payment_completed",
        metadata: {
          paymentId: payment.id,
          paymentKind: payment.kind,
          amountCents: payment.amountCents,
        },
        ip,
        userAgent: sanitizeUserAgent(context.request),
      });
    } catch (err) {
      console.error("Failed to log payment_completed event", err);
    }

    return context.redirect(`/c/${safeToken}?notice=payment_received`);
  } catch (error) {
    console.error("PayPal capture error", error);
    return context.redirect(`/c/${safeToken}?notice=payment_capture_failed`);
  }
};
