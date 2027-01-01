import type { AppEnv } from "./env";
import { fetchWithTimeout, timingSafeEqual } from "./security";

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TURNSTILE_TIMEOUT_MS = 5_000;

let warnedUnconfiguredInProd = false;

/** @internal Reset module-level one-time warning flag in unit tests. */
export function resetTurnstileUnconfiguredWarningForTests(): void {
  warnedUnconfiguredInProd = false;
}

function isNonDevEnvironment(env?: { APP_URL?: string }): boolean {
  const viteEnv = (
    import.meta as ImportMeta & { env?: { PROD?: boolean; DEV?: boolean } }
  ).env;
  if (viteEnv?.PROD === true) return true;
  if (typeof process !== "undefined" && process.env?.NODE_ENV === "production") {
    return true;
  }
  if (viteEnv?.DEV === true) return false;
  if (env?.APP_URL) {
    try {
      const host = new URL(env.APP_URL).hostname.toLowerCase().replace(/^\[|\]$/g, "");
      if (
        host !== "localhost" &&
        host !== "127.0.0.1" &&
        host !== "::1" &&
        !host.endsWith(".localhost")
      ) {
        return true;
      }
    } catch {
      // Ignore malformed APP_URL values when checking environment.
    }
  }
  return false;
}

export function isTurnstileConfigured(
  env: Pick<AppEnv, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET_KEY">,
): boolean {
  return Boolean(env.TURNSTILE_SITE_KEY?.trim() && env.TURNSTILE_SECRET_KEY?.trim());
}

/**
 * Verify a Cloudflare Turnstile response token server-side.
 * - When Turnstile is not configured on the deployment, returns `{ ok: true, skipped: true }`
 *   (and logs a one-time warning in non-dev / production environments so misconfigured deploys are visible).
 * - When configured, fails closed on missing/invalid tokens or upstream errors.
 */
export async function verifyTurnstileToken(
  env: Pick<AppEnv, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET_KEY"> & {
    APP_URL?: string;
  },
  token: string | null | undefined,
  remoteIp?: string | null,
): Promise<{ ok: boolean; skipped?: boolean; errorCodes?: string[] }> {
  if (!isTurnstileConfigured(env)) {
    if (!warnedUnconfiguredInProd && isNonDevEnvironment(env)) {
      warnedUnconfiguredInProd = true;
      console.warn(
        "[turnstile] TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY are unset in a non-dev environment; bot protection is disabled (fail-open).",
      );
    }
    return { ok: true, skipped: true };
  }

  const trimmed = token?.trim();
  if (!trimmed || trimmed.length > 4096) {
    return { ok: false, errorCodes: ["missing-input-response"] };
  }

  const body = new URLSearchParams({
    secret: env.TURNSTILE_SECRET_KEY!.trim(),
    response: trimmed,
  });
  if (remoteIp && remoteIp !== "unknown") {
    body.set("remoteip", remoteIp);
  }

  try {
    const res = await fetchWithTimeout(
      TURNSTILE_VERIFY_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      TURNSTILE_TIMEOUT_MS,
    );
    if (!res.ok) {
      return { ok: false, errorCodes: [`http-${res.status}`] };
    }
    const data = (await res.json()) as {
      success?: boolean;
      "error-codes"?: string[];
    };
    return {
      ok: data.success === true,
      errorCodes: Array.isArray(data["error-codes"]) ? data["error-codes"] : undefined,
    };
  } catch (err) {
    console.error("Turnstile siteverify failed", err);
    return { ok: false, errorCodes: ["verify-network-error"] };
  }
}

/**
 * Optional server-to-server Bearer token check for Zapier/Make JSON webhooks posting
 * to `/api/intake/[workspaceSlug]` when Turnstile is enabled for browser forms.
 */
export async function hasValidIntakeWebhookSecret(
  request: Request,
  env: Pick<AppEnv, "INTAKE_WEBHOOK_SECRET">,
): Promise<boolean> {
  const configured = env.INTAKE_WEBHOOK_SECRET?.trim();
  if (!configured) return false;
  const auth = request.headers.get("authorization") ?? "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const provided = match?.[1]?.trim() || request.headers.get("x-intake-secret")?.trim();
  if (!provided) return false;
  return timingSafeEqual(provided, configured);
}
