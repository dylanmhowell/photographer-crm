import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { payments } from "../../../../../db/schema";
import { getJobByClientToken } from "../../../../../lib/jobs";
import { createPayPalOrder } from "../../../../../lib/paypal";
import { getAppContext } from "../../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);
  const token = context.params.token!;
  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });

  const form = await context.request.formData();
  const paymentId = String(form.get("paymentId") ?? "");
  const payment = job.payments.find((p) => p.id === paymentId && p.status !== "completed");
  if (!payment) {
    return context.redirect(`/c/${token}?notice=Payment%20not%20found`);
  }

  try {
    const order = await createPayPalOrder(env, {
      amountCents: payment.amountCents,
      description: `${job.title} — ${payment.kind}`,
      customId: payment.id,
      returnUrl: new URL(
        `/api/c/${token}/paypal/capture?paymentId=${payment.id}`,
        env.APP_URL,
      ).toString(),
      cancelUrl: new URL(`/c/${token}?notice=Payment%20cancelled`, env.APP_URL).toString(),
    });

    await db
      .update(payments)
      .set({ providerOrderId: order.id, updatedAt: new Date() })
      .where(eq(payments.id, payment.id));

    const approve = order.links.find((l) => l.rel === "approve")?.href;
    if (!approve) throw new Error("Missing PayPal approve link");
    return context.redirect(approve);
  } catch (error) {
    const message = error instanceof Error ? error.message : "PayPal error";
    return context.redirect(`/c/${token}?notice=${encodeURIComponent(message)}`);
  }
};
