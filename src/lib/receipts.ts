import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { jobs } from "../db/schema";
import { brandedPortalLink, resolveBrand, wrapBrandedEmailHtml } from "./brand";
import { sendEmail } from "./email";
import type { AppEnv } from "./env";
import { formatCents } from "./money";
import { amountPaid, balanceDueCents } from "./payments-schedule";
import { escapeHtml } from "./security";
import { resolveStudioName } from "./studio";
import {
  formatJobTaxLineLabel,
  resolveJobTotals,
  resolvePaymentAmounts,
} from "./tax";

export async function sendPaymentReceiptEmail(
  db: Db,
  env: AppEnv,
  opts: { jobId: string; paymentId: string },
): Promise<void> {
  const job = await db.query.jobs.findFirst({
    where: eq(jobs.id, opts.jobId),
    with: {
      client: true,
      workspace: true,
      payments: true,
    },
  });
  if (!job || !job.workspace || !job.client) return;

  const payment = job.payments.find((p) => p.id === opts.paymentId);
  if (!payment) return;

  const workspace = job.workspace;
  const studioName = resolveStudioName(workspace);
  const brand = resolveBrand(workspace);
  const totals = resolveJobTotals(job);
  const taxLineLabel = formatJobTaxLineLabel(job);
  const payAmt = resolvePaymentAmounts(payment);
  const paidTotalCents = amountPaid(job.payments);
  const remainingCents = balanceDueCents(totals.totalCents, job.payments);

  const invoiceUrl = new URL(
    `/c/${encodeURIComponent(job.clientToken)}/invoice`,
    env.APP_URL,
  ).toString();
  const paidDateLabel = (payment.paidAt ?? new Date()).toLocaleDateString(
    "en-US",
    {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: workspace.timezone,
    },
  );
  const paymentKindLabel =
    payment.kind.charAt(0).toUpperCase() + payment.kind.slice(1);

  const bodyHtml = `<p style="margin:0 0 12px;">Hi ${escapeHtml(job.client.name)},</p>
<p style="margin:0 0 16px;">Thank you — we received your <strong>${escapeHtml(paymentKindLabel.toLowerCase())} payment</strong> of <strong>${escapeHtml(formatCents(payAmt.amountCents))}</strong> on ${escapeHtml(paidDateLabel)} for <strong>${escapeHtml(job.title)}</strong>.</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:0 0 16px;font-size:14px;">
  <tr>
    <td style="padding:6px 0;color:#57534e;border-bottom:1px solid #e7e0d5;">This payment (${escapeHtml(paymentKindLabel)})</td>
    <td align="right" style="padding:6px 0;font-weight:600;border-bottom:1px solid #e7e0d5;">${escapeHtml(formatCents(payAmt.amountCents))}</td>
  </tr>
  ${
    payAmt.taxCents > 0
      ? `<tr>
    <td style="padding:4px 0 4px 12px;color:#78716c;font-size:13px;">Subtotal</td>
    <td align="right" style="padding:4px 0;color:#78716c;font-size:13px;">${escapeHtml(formatCents(payAmt.subtotalCents))}</td>
  </tr>
  <tr>
    <td style="padding:4px 0 8px 12px;color:#78716c;font-size:13px;border-bottom:1px solid #e7e0d5;">${escapeHtml(totals.taxLabel)}</td>
    <td align="right" style="padding:4px 0 8px;color:#78716c;font-size:13px;border-bottom:1px solid #e7e0d5;">${escapeHtml(formatCents(payAmt.taxCents))}</td>
  </tr>`
      : ""
  }
  <tr>
    <td style="padding:8px 0 4px;color:#57534e;">Order subtotal</td>
    <td align="right" style="padding:8px 0 4px;color:#57534e;">${escapeHtml(formatCents(totals.subtotalCents))}</td>
  </tr>
  <tr>
    <td style="padding:4px 0;color:#57534e;">${escapeHtml(taxLineLabel)}</td>
    <td align="right" style="padding:4px 0;color:#57534e;">${escapeHtml(formatCents(totals.taxCents))}</td>
  </tr>
  <tr>
    <td style="padding:6px 0;font-weight:600;border-top:1px solid #e7e0d5;">Final total</td>
    <td align="right" style="padding:6px 0;font-weight:600;border-top:1px solid #e7e0d5;">${escapeHtml(formatCents(totals.totalCents))}</td>
  </tr>
  <tr>
    <td style="padding:4px 0;color:#0f766e;">Total paid to date</td>
    <td align="right" style="padding:4px 0;color:#0f766e;">${escapeHtml(formatCents(paidTotalCents))}</td>
  </tr>
  <tr>
    <td style="padding:6px 0;font-weight:600;border-top:1px solid #e7e0d5;">Balance due</td>
    <td align="right" style="padding:6px 0;font-weight:600;border-top:1px solid #e7e0d5;">${escapeHtml(formatCents(remainingCents))}</td>
  </tr>
</table>
${payment.providerCaptureId ? `<p style="margin:0 0 12px;font-size:12px;color:#78716c;">Transaction reference: ${escapeHtml(payment.providerCaptureId)}</p>` : ""}
${brandedPortalLink(invoiceUrl, "View printable invoice / receipt", brand.accentColor)}`;

  const html = wrapBrandedEmailHtml({
    brand,
    studioName,
    studioInfo: workspace,
    bodyHtml,
  });

  await sendEmail(db, env, {
    workspaceId: workspace.id,
    jobId: job.id,
    kind: "payment_receipt",
    to: job.client.email,
    replyTo: workspace.contactEmail,
    subject: `Receipt for ${job.title} (${formatCents(payAmt.amountCents)})`,
    html,
  });
}
