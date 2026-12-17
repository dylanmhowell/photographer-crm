import type { AppEnv } from "./env";

const SIGNWELL_API = "https://www.signwell.com/api/v1";

export type SignWellRecipient = {
  id: string;
  email: string;
  name: string;
  embedded_signing_url?: string | null;
  status?: string;
};

export type SignWellDocument = {
  id: string;
  status: string;
  name?: string;
  recipients: SignWellRecipient[];
  metadata?: Record<string, string>;
};

export type SignWellWebhookPayload = {
  event: {
    hash: string;
    time: number;
    type: string;
    related_signer?: { email?: string; name?: string };
  };
  data: {
    object: SignWellDocument;
    account_id?: string;
  };
};

export function isSignWellConfigured(env: AppEnv): boolean {
  return Boolean(env.SIGNWELL_API_KEY);
}

export function isSignWellTestMode(env: AppEnv): boolean {
  if (env.SIGNWELL_TEST_MODE === "false" || env.SIGNWELL_TEST_MODE === "0") {
    return false;
  }
  // Default to test mode unless explicitly disabled — safer for new deploys.
  return true;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Build an HTML contract file SignWell can convert, with a signature page. */
export function contractToHtmlFile(opts: {
  title: string;
  studioName: string;
  contractBody: string;
}): { name: string; file_base64: string } {
  const body = escapeHtml(opts.contractBody);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(opts.title)}</title>
</head>
<body style="font-family: Georgia, 'Times New Roman', serif; color: #1c1917; line-height: 1.55; max-width: 720px; margin: 0 auto; padding: 48px 40px;">
  <p style="font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #78716c; margin: 0 0 8px;">${escapeHtml(opts.studioName)}</p>
  <h1 style="font-size: 28px; font-weight: 600; margin: 0 0 24px;">${escapeHtml(opts.title)}</h1>
  <div style="white-space: pre-wrap; font-size: 14px;">${body}</div>
</body>
</html>`;

  // btoa needs binary-safe latin1; contracts are UTF-8 — encode via bytes.
  const bytes = new TextEncoder().encode(html);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const file_base64 = btoa(binary);

  return {
    name: `${opts.title.replace(/[^\w.-]+/g, "_").slice(0, 80) || "contract"}.html`,
    file_base64,
  };
}

async function signwellFetch(
  env: AppEnv,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  if (!env.SIGNWELL_API_KEY) {
    throw new Error("SignWell is not configured");
  }

  const headers = new Headers(init?.headers);
  headers.set("X-Api-Key", env.SIGNWELL_API_KEY);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(`${SIGNWELL_API}${path}`, { ...init, headers });
}

export async function createSignWellDocument(
  env: AppEnv,
  opts: {
    name: string;
    studioName: string;
    contractBody: string;
    jobId: string;
    clientToken: string;
    client: { name: string; email: string };
    photographer?: { name: string; email: string } | null;
    redirectUrl: string;
    declineRedirectUrl: string;
  },
): Promise<SignWellDocument> {
  const file = contractToHtmlFile({
    title: opts.name,
    studioName: opts.studioName,
    contractBody: opts.contractBody,
  });

  const recipients: {
    id: string;
    email: string;
    name: string;
  }[] = [
    {
      id: "1",
      email: opts.client.email,
      name: opts.client.name,
    },
  ];

  if (opts.photographer?.email) {
    recipients.push({
      id: "2",
      email: opts.photographer.email,
      name: opts.photographer.name,
    });
  }

  const body = {
    test_mode: isSignWellTestMode(env),
    name: opts.name,
    subject: `Please sign: ${opts.name}`,
    message: `<p>Please review and sign this photography agreement from ${escapeHtml(opts.studioName)}.</p>`,
    files: [file],
    recipients,
    draft: false,
    with_signature_page: true,
    apply_signing_order: recipients.length > 1,
    embedded_signing: true,
    embedded_signing_notifications: true,
    reminders: true,
    allow_decline: true,
    redirect_url: opts.redirectUrl,
    decline_redirect_url: opts.declineRedirectUrl,
    metadata: {
      job_id: opts.jobId,
      client_token: opts.clientToken,
    },
    custom_requester_name: opts.studioName,
  };

  const res = await signwellFetch(env, "/documents", {
    method: "POST",
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`SignWell create document failed (${res.status}): ${text}`);
  }

  return (await res.json()) as SignWellDocument;
}

export async function getSignWellDocument(
  env: AppEnv,
  documentId: string,
): Promise<SignWellDocument> {
  const res = await signwellFetch(env, `/documents/${documentId}`);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`SignWell get document failed (${res.status}): ${text}`);
  }
  return (await res.json()) as SignWellDocument;
}

export function recipientSigningUrl(
  doc: SignWellDocument,
  email: string,
): string | null {
  const recipient = doc.recipients.find(
    (r) => r.email.toLowerCase() === email.toLowerCase(),
  );
  return recipient?.embedded_signing_url || null;
}

export async function verifySignWellWebhook(
  payload: SignWellWebhookPayload,
  webhookId: string,
): Promise<boolean> {
  const event = payload.event;
  if (!event?.type || event.time == null || !event.hash) return false;

  const expected = await hmacSha256Hex(webhookId, `${event.type}@${event.time}`);
  return timingSafeEqual(expected, event.hash);
}

async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) {
    out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return out === 0;
}
