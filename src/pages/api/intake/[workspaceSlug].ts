import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { workspaces } from "../../../db/schema";
import {
  createInquiry,
  notifyStudioOfInquiry,
  parseInquiryPayload,
} from "../../../lib/inquiries";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, escapeHtml, getClientIp } from "../../../lib/security";
import { normalizeWebsiteUrl, resolveStudioName } from "../../../lib/studio";
import {
  hasValidIntakeWebhookSecret,
  isTurnstileConfigured,
  verifyTurnstileToken,
} from "../../../lib/turnstile";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, X-Intake-Secret",
  "Access-Control-Max-Age": "86400",
};

const REDIRECT_FIELDS = ["redirect", "_redirect", "_next", "redirect_url", "thank_you_url"];

async function readPayload(request: Request): Promise<Record<string, string> | null> {
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as unknown;
      if (!body || typeof body !== "object" || Array.isArray(body)) return null;
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
        if (typeof value === "string") out[key] = value;
        else if (typeof value === "number" || typeof value === "boolean") out[key] = String(value);
        else if (Array.isArray(value)) out[key] = value.filter((v) => typeof v === "string").join(", ");
      }
      return out;
    }
    const form = await request.formData();
    const out: Record<string, string> = {};
    for (const key of new Set(form.keys())) {
      out[key] = form
        .getAll(key)
        .filter((v): v is string => typeof v === "string")
        .join(", ");
    }
    return out;
  } catch {
    return null;
  }
}

/** Only bounce back to an HTTPS page on the studio's configured website (prevents open redirects). */
export function safeIntakeRedirect(
  raw: string | undefined,
  websiteUrl: string | null,
): string | null {
  if (!raw) return null;
  const site = normalizeWebsiteUrl(websiteUrl);
  if (!site) return null;
  try {
    const target = new URL(raw);
    if (target.protocol !== "https:") return null;
    if (target.username || target.password) return null;
    const siteHost = new URL(site).hostname.toLowerCase().replace(/^www\./, "");
    const host = target.hostname.toLowerCase().replace(/^www\./, "");
    return host === siteHost || host.endsWith(`.${siteHost}`) ? target.toString() : null;
  } catch {
    return null;
  }
}

function wantsJson(request: Request): boolean {
  const contentType = request.headers.get("content-type") ?? "";
  const accept = request.headers.get("accept") ?? "";
  return contentType.includes("application/json") || (accept.includes("application/json") && !accept.includes("text/html"));
}

function htmlPage(title: string, message: string, status: number): Response {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeHtml(title)}</title></head>
<body style="margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f7f4ef;color:#1c1917;">
<div style="max-width:480px;margin:15vh auto;padding:28px;background:#fff;border:1px solid #e7e0d5;border-radius:16px;text-align:center;">
<h1 style="margin:0 0 8px;font-size:24px;">${escapeHtml(title)}</h1>
<p style="margin:0;color:#57534e;line-height:1.5;">${escapeHtml(message)}</p>
</div></body></html>`;
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...CORS_HEADERS },
  });
}

export const OPTIONS: APIRoute = () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const POST: APIRoute = async (context) => {
  const { request } = context;
  const json = wantsJson(request);
  const fail = (status: number, error: string, message: string) =>
    json
      ? Response.json({ ok: false, error }, { status, headers: CORS_HEADERS })
      : htmlPage("Something went wrong", message, status);

  const slug = context.params.workspaceSlug ?? "";
  const ip = getClientIp(request);
  const { db, env, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(kv, `intake:${slug}:${ip}`, 8, 10 * 60_000);
  if (!rate.allowed) {
    return fail(429, "rate_limited", "Too many submissions. Please wait a few minutes and try again.");
  }

  const workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.slug, slug) });
  if (!workspace) return fail(404, "not_found", "This contact form isn't connected to a studio.");

  const payload = await readPayload(request);
  if (!payload) return fail(400, "invalid_body", "We couldn't read your submission. Please try again.");

  // If Cloudflare Turnstile is configured, require a valid human verification token
  // unless an authenticated server-to-server webhook secret is provided (e.g. Zapier/Make).
  if (isTurnstileConfigured(env)) {
    const webhookAuthed = await hasValidIntakeWebhookSecret(request, env);
    if (!webhookAuthed) {
      const turnstileToken =
        payload["cf-turnstile-response"] ?? payload.cf_turnstile_response ?? "";
      const check = await verifyTurnstileToken(env, turnstileToken, ip);
      if (!check.ok) {
        return fail(
          403,
          "turnstile_failed",
          "Please go back, complete the verification check, and submit again.",
        );
      }
    }
  }

  const redirectRaw = REDIRECT_FIELDS.map((f) => payload[f]).find(Boolean);
  const redirectTo = safeIntakeRedirect(redirectRaw, workspace.websiteUrl);
  const studioName = resolveStudioName(workspace);
  const success = () => {
    if (json) return Response.json({ ok: true }, { headers: CORS_HEADERS });
    if (redirectTo) return Response.redirect(redirectTo, 303);
    return htmlPage(
      "Thank you!",
      `Your message was sent to ${studioName}. You'll hear back soon.`,
      200,
    );
  };

  const parsed = parseInquiryPayload(payload);
  if (!parsed.ok) {
    return fail(
      400,
      parsed.error,
      parsed.error === "invalid_email"
        ? "Please go back and enter a valid email address."
        : "Please go back and enter your name.",
    );
  }

  // Honeypot hit: pretend it worked so bots don't retry.
  if (parsed.isSpam) return success();

  const pageReferer = request.headers.get("referer");
  if (!parsed.data.landingPage && pageReferer) {
    parsed.data.landingPage = pageReferer.slice(0, 500);
  }

  try {
    const inquiry = await createInquiry({
      db,
      env,
      workspace,
      input: parsed.data,
      intakeMethod: "website_form",
    });
    await notifyStudioOfInquiry({ db, env, workspace, inquiry });
  } catch (err) {
    console.error("Failed to save website inquiry", err);
    return fail(500, "save_failed", "We couldn't save your message. Please try again or email us directly.");
  }

  return success();
};
