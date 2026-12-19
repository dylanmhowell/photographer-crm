import type { Db } from "../db";
import {
  brandedPortalLink,
  resolveBrand,
  wrapBrandedEmailHtml,
  type WorkspaceBrandFields,
} from "./brand";
import { sendEmail } from "./email";
import type { AppEnv } from "./env";
import { balanceDueCents } from "./payments-schedule";
import { escapeHtml, sanitizePublicHttpsUrl } from "./security";
import { sendSms } from "./sms";
import type { WorkspaceStudioInfo } from "./studio";
import {
  buildJobTemplateVars,
  listWorkspaceTemplates,
  renderEmailSubject,
  renderMessageText,
} from "./templates";

export type GalleryProviderId =
  | "pic-time"
  | "pixieset"
  | "shootproof"
  | "cloudspot"
  | "smugmug"
  | "pass"
  | "google-drive"
  | "dropbox"
  | "other";

export type GalleryProviderMeta = {
  id: GalleryProviderId;
  name: string;
  urlPlaceholder: string;
  hostPatterns: readonly string[];
  supportsPassword: boolean;
  supportsDownloadPin: boolean;
  automationHint: string;
};

export const GALLERY_PROVIDERS: readonly GalleryProviderMeta[] = [
  {
    id: "pic-time",
    name: "Pic-Time",
    urlPlaceholder: "https://yourstudio.pic-time.com/client-gallery",
    hostPatterns: ["pic-time.com"],
    supportsPassword: true,
    supportsDownloadPin: true,
    automationHint:
      "Pic-Time does not provide a public REST API. Paste any Pic-Time link (including custom domains) or connect Pic-Time's Zapier trigger to /api/webhooks/gallery.",
  },
  {
    id: "pixieset",
    name: "Pixieset",
    urlPlaceholder: "https://yourstudio.pixieset.com/client-gallery/",
    hostPatterns: ["pixieset.com"],
    supportsPassword: true,
    supportsDownloadPin: true,
    automationHint:
      "Paste the Pixieset collection link along with any optional password or download PIN.",
  },
  {
    id: "shootproof",
    name: "ShootProof",
    urlPlaceholder: "https://yourstudio.shootproof.com/gallery/...",
    hostPatterns: ["shootproof.com"],
    supportsPassword: true,
    supportsDownloadPin: true,
    automationHint:
      "Paste the ShootProof gallery link and optional access password or download PIN.",
  },
  {
    id: "cloudspot",
    name: "CloudSpot",
    urlPlaceholder: "https://yourstudio.cloudspot.io/gallery/...",
    hostPatterns: ["cloudspot.io"],
    supportsPassword: true,
    supportsDownloadPin: true,
    automationHint:
      "Paste the CloudSpot gallery link and optional download PIN.",
  },
  {
    id: "smugmug",
    name: "SmugMug",
    urlPlaceholder: "https://yourstudio.smugmug.com/...",
    hostPatterns: ["smugmug.com"],
    supportsPassword: true,
    supportsDownloadPin: false,
    automationHint:
      "Paste your SmugMug gallery URL and optional gallery password.",
  },
  {
    id: "pass",
    name: "Pass Gallery",
    urlPlaceholder: "https://yourstudio.passgallery.com/...",
    hostPatterns: ["passgallery.com", "pass.us"],
    supportsPassword: true,
    supportsDownloadPin: true,
    automationHint:
      "Paste your Pass Gallery share URL and optional download PIN.",
  },
  {
    id: "google-drive",
    name: "Google Drive",
    urlPlaceholder: "https://drive.google.com/drive/folders/...",
    hostPatterns: ["drive.google.com"],
    supportsPassword: false,
    supportsDownloadPin: false,
    automationHint:
      "Make sure link sharing is set to 'Anyone with the link can view'.",
  },
  {
    id: "dropbox",
    name: "Dropbox",
    urlPlaceholder: "https://www.dropbox.com/scl/fo/...",
    hostPatterns: ["dropbox.com"],
    supportsPassword: true,
    supportsDownloadPin: false,
    automationHint:
      "Paste a shared Dropbox folder link and optional link password.",
  },
  {
    id: "other",
    name: "Other / Custom provider",
    urlPlaceholder: "https://gallery.yourstudio.com/client-name",
    hostPatterns: [],
    supportsPassword: true,
    supportsDownloadPin: true,
    automationHint:
      "Works with any HTTPS gallery URL or custom studio domain.",
  },
] as const;

const PROVIDER_MAP = new Map<GalleryProviderId, GalleryProviderMeta>(
  GALLERY_PROVIDERS.map((p) => [p.id, p]),
);

export function isGalleryProviderId(
  value: string | null | undefined,
): value is GalleryProviderId {
  if (!value) return false;
  return PROVIDER_MAP.has(value as GalleryProviderId);
}

export function normalizeGalleryProviderId(
  value: string | null | undefined,
): GalleryProviderId | null {
  if (!value) return null;
  const cleaned = value.trim().toLowerCase();
  if (isGalleryProviderId(cleaned)) return cleaned;
  // Friendly aliases (e.g. from Zapier payloads)
  if (cleaned === "pictime" || cleaned === "pic time") return "pic-time";
  if (cleaned === "pass gallery" || cleaned === "passgallery") return "pass";
  if (cleaned === "google drive" || cleaned === "gdrive") return "google-drive";
  return null;
}

export function getGalleryProvider(
  id: string | null | undefined,
): GalleryProviderMeta {
  const normalized = normalizeGalleryProviderId(id);
  return PROVIDER_MAP.get(normalized ?? "other") ?? GALLERY_PROVIDERS[GALLERY_PROVIDERS.length - 1]!;
}

/** Detect gallery provider from a validated public HTTPS URL's hostname. */
export function detectGalleryProviderFromUrl(
  rawUrl: string | null | undefined,
): GalleryProviderId | null {
  const clean = sanitizePublicHttpsUrl(rawUrl);
  if (!clean) return null;
  try {
    const host = new URL(clean).hostname.toLowerCase();
    for (const provider of GALLERY_PROVIDERS) {
      for (const pattern of provider.hostPatterns) {
        if (host === pattern || host.endsWith(`.${pattern}`)) {
          return provider.id;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Pick the best provider id given an explicit form/webhook choice, the URL,
 * and the workspace's default gallery provider.
 */
export function resolveGalleryProvider(opts: {
  explicit?: string | null;
  url?: string | null;
  workspaceDefault?: string | null;
}): GalleryProviderId {
  const explicit = normalizeGalleryProviderId(opts.explicit);
  const detected = detectGalleryProviderFromUrl(opts.url);

  // If the user left it as "auto" / unset, prefer URL auto-detection, then workspace default.
  if (explicit && explicit !== "other") return explicit;
  if (detected) return detected;
  if (explicit) return explicit;
  const wsDefault = normalizeGalleryProviderId(opts.workspaceDefault);
  return wsDefault ?? "other";
}

export function isGalleryWebhookConfigured(
  env: Pick<AppEnv, "GALLERY_WEBHOOK_SECRET">,
): boolean {
  return Boolean(env.GALLERY_WEBHOOK_SECRET?.trim());
}

export function isGalleryLockedByPayment(job: {
  galleryRequireFullPayment: boolean;
  packageTotalCents: number;
  payments: { status: string; amountCents: number }[];
}): boolean {
  if (!job.galleryRequireFullPayment) return false;
  return balanceDueCents(job.packageTotalCents, job.payments) > 0;
}

export function isGalleryExpired(expiresAt: Date | null | undefined): boolean {
  if (!expiresAt) return false;
  return expiresAt.getTime() < Date.now();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function extractMetaImageFromHtml(html: string, baseUrl: string): string | null {
  const metaTags = html.match(/<meta\b[^>]*>/gi);
  if (!metaTags) return null;

  const findContent = (targetNames: string[]): string | null => {
    for (const tag of metaTags) {
      const propMatch = tag.match(
        /\b(?:property|name)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i,
      );
      const rawProp = (propMatch?.[1] ?? propMatch?.[2] ?? propMatch?.[3] ?? "")
        .trim()
        .toLowerCase();
      if (!targetNames.includes(rawProp)) continue;

      const contentMatch = tag.match(
        /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
      );
      const rawContent = decodeHtmlEntities(
        (contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? "").trim(),
      );
      if (!rawContent) continue;

      try {
        const resolved = new URL(rawContent, baseUrl).toString();
        const safe = sanitizePublicHttpsUrl(resolved);
        if (safe) return safe;
      } catch {
        continue;
      }
    }
    return null;
  };

  return (
    findContent(["og:image:secure_url", "og:image"]) ??
    findContent(["twitter:image", "twitter:image:src"])
  );
}

/**
 * Best-effort Open Graph cover photo lookup for gallery links (Pic-Time, Pixieset,
 * ShootProof, CloudSpot, etc. expose the gallery cover photo via og:image).
 * Strict SSRF guard, short timeout, and 64 KB read cap. Returns null on any failure.
 */
export async function fetchGalleryCoverImage(
  rawUrl: string,
): Promise<string | null> {
  const safeUrl = sanitizePublicHttpsUrl(rawUrl);
  if (!safeUrl) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4_000);

  try {
    const res = await fetch(safeUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "SimpleCRM-GalleryPreview/1.0",
      },
    });
    if (!res.ok) return null;

    // Ensure final redirected destination is also a safe public HTTPS URL.
    const finalUrl = sanitizePublicHttpsUrl(res.url || safeUrl);
    if (!finalUrl) return null;

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      return null;
    }

    const reader = res.body?.getReader();
    if (!reader) return null;

    const maxBytes = 65_536;
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
      // Stop reading as soon as </head> appears.
      const tail = new TextDecoder().decode(value);
      if (tail.toLowerCase().includes("</head>")) break;
    }

    try {
      await reader.cancel();
    } catch {
      // Ignore stream cancel errors.
    }

    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const html = new TextDecoder().decode(combined);
    return extractMetaImageFromHtml(html, finalUrl);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export type GalleryNotificationResult = {
  emailsSent: number;
  smsSent: number;
};

/**
 * Send branded gallery delivery email(s) and optional SMS using the workspace's
 * `gallery_ready` message templates. Respects payment gating so locked galleries
 * never leak raw credentials in notifications.
 */
export async function sendGalleryReadyNotifications(
  db: Db,
  env: AppEnv,
  opts: {
    workspace: WorkspaceBrandFields &
      WorkspaceStudioInfo & {
        id: string;
        timezone: string;
      };
    job: {
      id: string;
      title: string;
      eventDate: Date;
      packageTotalCents: number;
      clientToken: string;
      galleryProvider: string | null;
      galleryUrl: string | null;
      galleryPassword: string | null;
      galleryDownloadPin: string | null;
      galleryCoverImageUrl: string | null;
      galleryMessage: string | null;
      galleryExpiresAt: Date | null;
      galleryRequireFullPayment: boolean;
      package?: { name: string } | null;
      payments: { kind: string; status: string; amountCents: number; dueAt: Date | null }[];
      client: {
        name: string;
        email: string;
        phone: string | null;
        secondaryEmail: string | null;
      };
    };
  },
): Promise<GalleryNotificationResult> {
  const { workspace, job } = opts;
  const templates = (await listWorkspaceTemplates(db, workspace.id)).filter(
    (t) => t.enabled && t.trigger === "gallery_ready",
  );

  const portalUrl = new URL(
    `/c/${encodeURIComponent(job.clientToken)}#gallery`,
    env.APP_URL,
  ).toString();
  const studioName = workspace.businessName || workspace.name;
  const brand = resolveBrand(workspace);
  const locked = isGalleryLockedByPayment(job);
  const providerMeta = getGalleryProvider(job.galleryProvider);

  const vars = buildJobTemplateVars({
    studio: workspace,
    timezone: workspace.timezone,
    clientName: job.client.name,
    jobTitle: job.title,
    packageName: job.package?.name,
    eventDate: job.eventDate,
    packageTotalCents: job.packageTotalCents,
    payments: job.payments,
    portalUrl,
    gallery: {
      url: locked ? portalUrl : job.galleryUrl,
      providerName: providerMeta.name,
      password: locked ? "" : job.galleryPassword,
      downloadPin: locked ? "" : job.galleryDownloadPin,
      expiresAt: job.galleryExpiresAt,
      message: job.galleryMessage,
    },
  });

  const recipients = [job.client.email];
  if (
    job.client.secondaryEmail &&
    job.client.secondaryEmail.toLowerCase() !== job.client.email.toLowerCase()
  ) {
    recipients.push(job.client.secondaryEmail);
  }

  let emailsSent = 0;
  let smsSent = 0;

  const coverUrl = sanitizePublicHttpsUrl(job.galleryCoverImageUrl);
  const coverHtml = coverUrl
    ? `<p style="margin:0 0 18px;"><a href="${escapeHtml(portalUrl)}" style="display:block;text-decoration:none;"><img src="${escapeHtml(coverUrl)}" alt="${escapeHtml(job.title)}" style="display:block;width:100%;max-width:520px;height:auto;border-radius:10px;border:1px solid #e7e5e4;" /></a></p>`
    : "";

  const detailRows: string[] = [];
  if (locked) {
    detailRows.push(
      `<strong>Access:</strong> Complete your remaining balance of ${escapeHtml(vars.balanceDue)} in your client portal to unlock your gallery.`,
    );
  } else {
    if (job.galleryPassword) {
      detailRows.push(
        `<strong>Gallery password:</strong> <code style="background:#f5f5f4;padding:2px 6px;border-radius:4px;">${escapeHtml(job.galleryPassword)}</code>`,
      );
    }
    if (job.galleryDownloadPin) {
      detailRows.push(
        `<strong>Download PIN:</strong> <code style="background:#f5f5f4;padding:2px 6px;border-radius:4px;">${escapeHtml(job.galleryDownloadPin)}</code>`,
      );
    }
    if (vars.galleryExpiresAt) {
      detailRows.push(
        `<strong>Available until:</strong> ${escapeHtml(vars.galleryExpiresAt)}`,
      );
    }
  }

  const detailsBoxHtml =
    detailRows.length > 0
      ? `<div style="margin:18px 0 0;padding:14px 16px;background:#ffffff;border:1px solid #e7e5e4;border-radius:10px;font-size:14px;">${detailRows.map((row) => `<p style="margin:0 0 6px;">${row}</p>`).join("").replace(/margin:0 0 6px;">([^<]*(?:<[^>]+>[^<]*)*)<\/p>$/, 'margin:0;">$1</p>')}</div>`
      : "";

  const emailTemplates = templates.filter((t) => t.channel === "email");
  const smsTemplates = templates.filter((t) => t.channel === "sms");

  for (const tpl of emailTemplates) {
    const subject =
      renderEmailSubject(
        tpl.subject || "Your final gallery is ready — {{jobTitle}}",
        vars,
      ) || `Your final gallery is ready — ${job.title}`;

    const renderedBody = renderMessageText(tpl.body, vars).trim();
    const paragraphs = renderedBody
      .split(/\r?\n\s*\r?\n/)
      .map((block) => block.trim())
      .filter(Boolean)
      .map((block) => {
        const safe = escapeHtml(block).replace(/\r?\n/g, "<br />");
        return `<p style="margin:0 0 12px;">${safe}</p>`;
      });

    const ctaText = tpl.ctaLabel?.trim()
      ? renderMessageText(tpl.ctaLabel.trim(), vars).trim()
      : "View your gallery";
    const ctaHtml = brandedPortalLink(portalUrl, ctaText, brand.accentColor);

    const html = wrapBrandedEmailHtml({
      brand,
      studioName,
      studioInfo: workspace,
      bodyHtml: `${coverHtml}${paragraphs.join("\n")}${detailsBoxHtml}\n${ctaHtml}`,
    });

    for (const to of recipients) {
      await sendEmail(db, env, {
        workspaceId: workspace.id,
        jobId: job.id,
        kind: "gallery_ready",
        to,
        subject,
        html,
      });
      emailsSent += 1;
    }
  }

  for (const tpl of smsTemplates) {
    if (!job.client.phone) continue;
    try {
      const sms = await sendSms(db, env, {
        workspaceId: workspace.id,
        jobId: job.id,
        kind: "gallery_ready",
        to: job.client.phone,
        body: renderMessageText(tpl.body, vars),
      });
      if (sms.sent) {
        smsSent += 1;
      }
    } catch (err) {
      console.error("Gallery ready SMS failed", {
        jobId: job.id,
        templateId: tpl.id,
        err,
      });
    }
  }

  return { emailsSent, smsSent };
}
