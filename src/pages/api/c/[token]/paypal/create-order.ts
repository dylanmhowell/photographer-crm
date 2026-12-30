import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { payments } from "../../../../../db/schema";
import {
  getJobByClientToken,
  isClientPortalExpired,
} from "../../../../../lib/jobs";
import { isAwaitingProposalSelection } from "../../../../../lib/proposals";
import {
  createPayPalOrder,
  PAYPAL_ALLOWED_HOSTS,
} from "../../../../../lib/paypal";
import { getAppContext } from "../../../../../lib/request";
import { resolvePaymentAmounts } from "../../../../../lib/tax";
import {
  checkEdgeRateLimit,
  getClientIp,
  isAllowedRedirectUrl,
} from "../../../../../lib/security";
import {
  isWorkspaceOwnerRequest,
  recordProposalEvent,
  sanitizeUserAgent,
} from "../../../../../lib/tracking";

export const POST: APIRoute = async (context) => {
  const token = context.params.token!;
  const safeToken = encodeURIComponent(token);

  const ip = getClientIp(context.request);
  const { db, env, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(
    kv,
    `portal:paypal-create:${ip}:${token}`,
    10,
    10 * 60_000,
  );
  if (!rate.allowed) {
    return context.redirect(`/c/${safeToken}?notice=rate_limited`);
  }

  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });
  if (isClientPortalExpired(job)) return new Response("Link expired", { status: 410 });

  // Allow payments on "completed" jobs too so clients can pay remaining balances to unlock
  // payment-gated galleries after the shoot is marked completed.
  if (job.status === "cancelled") {
    return context.redirect(`/c/${safeToken}?notice=job_cancelled`);
  }

  if (isAwaitingProposalSelection(job)) {
    return context.redirect(`/c/${safeToken}?notice=proposal_package_required`);
  }

  const form = await context.request.formData();
  const paymentId = String(form.get("paymentId") ?? "");
  const payment = job.payments.find(
    (p) => p.id === paymentId && p.status !== "completed" && p.amountCents > 0,
  );
  if (!payment) {
    return context.redirect(`/c/${safeToken}?notice=payment_not_found`);
  }

  try {
    const paymentAmounts = resolvePaymentAmounts(payment);
    const order = await createPayPalOrder(env, {
      amountCents: paymentAmounts.amountCents,
      subtotalCents: paymentAmounts.subtotalCents,
      taxCents: paymentAmounts.taxCents,
      description: `${job.title} — ${payment.kind}`,
      customId: payment.id,
      returnUrl: new URL(
        `/api/c/${safeToken}/paypal/capture?paymentId=${encodeURIComponent(payment.id)}`,
        env.APP_URL,
      ).toString(),
      cancelUrl: new URL(
        `/c/${safeToken}?notice=payment_cancelled`,
        env.APP_URL,
      ).toString(),
    });

    await db
      .update(payments)
      .set({ providerOrderId: order.id, updatedAt: new Date() })
      .where(and(eq(payments.id, payment.id), eq(payments.jobId, job.id)));

    const approve = order.links.find((l) => l.rel === "approve")?.href;
    if (!approve || !isAllowedRedirectUrl(approve, PAYPAL_ALLOWED_HOSTS)) {
      throw new Error("Invalid or missing PayPal approve link");
    }

    try {
      const isOwner = job.workspace
        ? await isWorkspaceOwnerRequest(context, env, job.workspace.ownerUserId)
        : false;
      if (!isOwner) {
        await recordProposalEvent(db, {
          workspaceId: job.workspaceId,
          jobId: job.id,
          type: "paypal_started",
          metadata: {
            paymentId: payment.id,
            paymentKind: payment.kind,
            amountCents: payment.amountCents,
          },
          ip,
          userAgent: sanitizeUserAgent(context.request),
        });
      }
    } catch (err) {
      console.error("Failed to log paypal_started event", err);
    }

    return context.redirect(approve);
  } catch (error) {
    console.error("PayPal create-order failed", error);
    return context.redirect(`/c/${safeToken}?notice=payment_error`);
  }
};
