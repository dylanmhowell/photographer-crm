import type { Db } from "../db";
import {
  brandedPortalLink,
  resolveBrand,
  wrapBrandedEmailHtml,
  type WorkspaceBrandFields,
} from "./brand";
import { sendEmail } from "./email";
import type { AppEnv } from "./env";
import { escapeHtml } from "./security";
import { resolveStudioName, type WorkspaceStudioInfo } from "./studio";
import { formatStudioDateTime } from "./tracking";

type ContractCopyWorkspace = WorkspaceBrandFields &
  WorkspaceStudioInfo & {
    id: string;
    timezone: string;
  };

type ContractCopyJob = {
  id: string;
  title: string;
  clientToken: string;
  contractBody: string | null;
  clientSignedAt: Date | null;
  clientSignatureName: string | null;
  clientSignatureIp?: string | null;
  clientSignatureContractHash?: string | null;
  photographerSignedAt: Date | null;
  photographerSignatureName: string | null;
  signwellDocumentId?: string | null;
  client: {
    name: string;
    email: string;
    secondaryEmail?: string | null;
  };
};

export function buildSignedContractHtmlDocument(opts: {
  studioName: string;
  timezone: string;
  job: ContractCopyJob;
}): string {
  const { studioName, timezone, job } = opts;
  const clientSignedLabel = job.clientSignedAt
    ? `${job.clientSignatureName || job.client.name} · ${formatStudioDateTime(job.clientSignedAt, timezone)} (${timezone})`
    : "Pending";
  const studioSignedLabel = job.photographerSignedAt
    ? `${job.photographerSignatureName || studioName} · ${formatStudioDateTime(job.photographerSignedAt, timezone)} (${timezone})`
    : "Pending counter-signature";

  const auditLines: string[] = [];
  if (job.signwellDocumentId) {
    auditLines.push(`SignWell Document ID: ${job.signwellDocumentId}`);
  }
  if (job.clientSignatureContractHash) {
    auditLines.push(`Contract SHA-256: ${job.clientSignatureContractHash}`);
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Signed Contract — ${escapeHtml(job.title)}</title>
  <style>
    body { font-family: Georgia, 'Times New Roman', serif; color: #1c1917; max-width: 760px; margin: 40px auto; padding: 0 24px; line-height: 1.6; }
    .eyebrow { font-family: system-ui, sans-serif; font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: #78716c; margin: 0 0 6px; }
    h1 { font-size: 26px; margin: 0 0 20px; }
    .contract { white-space: pre-wrap; font-size: 14px; border: 1px solid #e7e5e4; border-radius: 10px; padding: 24px; background: #fafaf9; }
    .sigs { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 24px; font-family: system-ui, sans-serif; font-size: 13px; }
    .sig-box { border: 1px solid #e7e5e4; border-radius: 8px; padding: 14px; }
    .sig-box strong { display: block; margin-bottom: 4px; }
    .audit { margin-top: 18px; font-family: ui-monospace, monospace; font-size: 11px; color: #78716c; }
  </style>
</head>
<body>
  <p class="eyebrow">${escapeHtml(studioName)} · Executed Contract Copy</p>
  <h1>${escapeHtml(job.title)}</h1>
  <div class="contract">${escapeHtml(job.contractBody ?? "")}</div>
  <div class="sigs">
    <div class="sig-box">
      <strong>Client signature</strong>
      <span>${escapeHtml(clientSignedLabel)}</span>
    </div>
    <div class="sig-box">
      <strong>Studio signature</strong>
      <span>${escapeHtml(studioSignedLabel)}</span>
    </div>
  </div>
  ${auditLines.length ? `<p class="audit">${auditLines.map((l) => escapeHtml(l)).join("<br />")}</p>` : ""}
</body>
</html>`;
}

/**
 * Email the client (and secondary email, plus studio on full execution) a permanent
 * copy of the signed contract as both an inline summary and an HTML attachment so they
 * retain their agreement even after the client portal link expires.
 */
export async function sendSignedContractCopy(
  db: Db,
  env: AppEnv,
  opts: {
    workspace: ContractCopyWorkspace;
    job: ContractCopyJob;
    stage: "client_signed" | "fully_executed";
  },
): Promise<{ sentCount: number }> {
  const { workspace, job, stage } = opts;
  if (!job.contractBody?.trim()) return { sentCount: 0 };

  const studioName = resolveStudioName(workspace);
  const brand = resolveBrand(workspace);
  const portalUrl = new URL(
    `/c/${encodeURIComponent(job.clientToken)}`,
    env.APP_URL,
  ).toString();

  const attachmentHtml = buildSignedContractHtmlDocument({
    studioName,
    timezone: workspace.timezone,
    job,
  });
  const safeFileSlug =
    job.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "contract";

  const isFullyExecuted = stage === "fully_executed";
  const subject = isFullyExecuted
    ? `Signed contract copy — ${job.title}`
    : `Your signed contract copy — ${job.title}`;

  const intro = isFullyExecuted
    ? `Both parties have signed the agreement for <strong>${escapeHtml(job.title)}</strong>. A permanent copy of your executed contract is attached to this email for your records.`
    : `Thank you for signing the agreement for <strong>${escapeHtml(job.title)}</strong>. A copy of your signed contract is attached to this email for your records${job.photographerSignedAt ? "" : " (you'll receive an updated copy once the studio counter-signs)"}.`;

  const sigRows: string[] = [];
  if (job.clientSignedAt) {
    sigRows.push(
      `<strong>Client signature:</strong> ${escapeHtml(job.clientSignatureName || job.client.name)} · ${escapeHtml(formatStudioDateTime(job.clientSignedAt, workspace.timezone))}`,
    );
  }
  if (job.photographerSignedAt) {
    sigRows.push(
      `<strong>Studio counter-signature:</strong> ${escapeHtml(job.photographerSignatureName || studioName)} · ${escapeHtml(formatStudioDateTime(job.photographerSignedAt, workspace.timezone))}`,
    );
  }
  if (job.clientSignatureContractHash) {
    sigRows.push(
      `<strong>Document fingerprint (SHA-256):</strong> <code style="font-size:12px;">${escapeHtml(job.clientSignatureContractHash.slice(0, 24))}…</code>`,
    );
  }

  const bodyHtml = `
    <p style="margin:0 0 14px;">Hi ${escapeHtml(job.client.name)},</p>
    <p style="margin:0 0 14px;">${intro}</p>
    <div style="margin:16px 0;padding:14px 16px;background:#ffffff;border:1px solid #e7e5e4;border-radius:10px;font-size:14px;">
      ${sigRows.map((row) => `<p style="margin:0 0 6px;">${row}</p>`).join("")}
    </div>
    ${brandedPortalLink(portalUrl, "Open your client portal", brand.accentColor)}
  `;

  const html = wrapBrandedEmailHtml({
    brand,
    studioName,
    studioInfo: workspace,
    bodyHtml,
  });

  const recipients = new Set<string>();
  if (job.client.email?.trim()) {
    recipients.add(job.client.email.trim().toLowerCase());
  }
  if (job.client.secondaryEmail?.trim()) {
    recipients.add(job.client.secondaryEmail.trim().toLowerCase());
  }
  if (isFullyExecuted && workspace.contactEmail?.trim()) {
    recipients.add(workspace.contactEmail.trim().toLowerCase());
  }

  let sentCount = 0;
  for (const to of recipients) {
    try {
      await sendEmail(db, env, {
        workspaceId: workspace.id,
        jobId: job.id,
        kind: isFullyExecuted ? "contract_executed_copy" : "contract_signed_copy",
        to,
        replyTo: workspace.contactEmail,
        subject,
        html,
        attachments: [
          {
            filename: `signed-contract-${safeFileSlug}.html`,
            content: attachmentHtml,
            contentType: "text/html; charset=utf-8",
          },
        ],
      });
      sentCount += 1;
    } catch (err) {
      console.error("Failed to send signed contract copy", { jobId: job.id, to, err });
    }
  }

  return { sentCount };
}
