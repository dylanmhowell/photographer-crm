import { resolveAppBrand, type AppBrandEnv, type ResolvedAppBrand } from "./app-brand";

export type AppEnv = AppBrandEnv & {
  DATABASE_URL: string;
  NEON_AUTH_BASE_URL: string;
  NEON_AUTH_COOKIE_SECRET: string;
  /** Optional dedicated 32+ char key for AES-256-GCM encryption at rest (OAuth, iCal, MFA). */
  TOKEN_ENCRYPTION_KEY?: string;
  APP_URL: string;
  /** Optional Cloudflare Turnstile keys for bot protection on forms & login */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Optional Bearer secret allowing Zapier/Make JSON posts to /api/intake when Turnstile is on */
  INTAKE_WEBHOOK_SECRET?: string;
  /** Optional Cloudflare Access JWT verification (e.g. yourteam.cloudflareaccess.com + AUD tag) */
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  RESEND_API_KEY?: string;
  /** Signing secret from Resend Webhooks (whsec_...) for /api/webhooks/resend */
  RESEND_WEBHOOK_SECRET?: string;
  EMAIL_FROM?: string;
  /** Optional fallback Reply-To address when a workspace Contact email isn't set */
  EMAIL_REPLY_TO?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  /** E.164 sender, e.g. +15551234567 */
  TWILIO_FROM_NUMBER?: string;
  PAYPAL_CLIENT_ID?: string;
  PAYPAL_CLIENT_SECRET?: string;
  PAYPAL_MODE?: "sandbox" | "live";
  /** SignWell e-sign — https://www.signwell.com (Settings → API) */
  SIGNWELL_API_KEY?: string;
  /** Webhook id from SignWell (HMAC key for /api/webhooks/signwell) */
  SIGNWELL_WEBHOOK_ID?: string;
  /** When "true" / unset in non-live deploys, creates test-mode docs (not billable) */
  SIGNWELL_TEST_MODE?: string;
  CRON_SECRET?: string;
  /** Protects /api/webhooks/gallery (e.g. Pic-Time via Zapier or custom gallery automation) */
  GALLERY_WEBHOOK_SECRET?: string;
  /** Optional Google Calendar OAuth credentials for real-time free/busy sync & event creation */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /**
   * When "true" or "1", allows multiple studio accounts to sign up.
   * Default (unset / "false"): single-owner mode — sign-up locks once the first workspace exists.
   */
  ALLOW_SIGNUP?: string;
  /**
   * Optional shared demo login on /login.
   * Enabled when DEMO_EMAIL and DEMO_PASSWORD (8+ chars) are set, unless DEMO_LOGIN_ENABLED is "false"/"0".
   * Always use a dedicated demo email — never your real studio owner account.
   */
  DEMO_LOGIN_ENABLED?: string;
  DEMO_EMAIL?: string;
  DEMO_PASSWORD?: string;
  DEMO_STUDIO_NAME?: string;
};

export function isMultiStudioSignupEnabled(env: Pick<AppEnv, "ALLOW_SIGNUP">): boolean {
  const raw = env.ALLOW_SIGNUP?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export function isDemoLoginEnabled(
  env: Pick<AppEnv, "DEMO_LOGIN_ENABLED" | "DEMO_EMAIL" | "DEMO_PASSWORD">,
): boolean {
  const toggle = env.DEMO_LOGIN_ENABLED?.trim().toLowerCase();
  if (toggle === "false" || toggle === "0") {
    return false;
  }
  const email = env.DEMO_EMAIL?.trim();
  const password = env.DEMO_PASSWORD;
  return Boolean(email && email.includes("@") && password && password.length >= 8);
}

export function isDemoUserEmail(
  email: string | null | undefined,
  env: Pick<AppEnv, "DEMO_LOGIN_ENABLED" | "DEMO_EMAIL" | "DEMO_PASSWORD">,
): boolean {
  if (!email || !isDemoLoginEnabled(env)) return false;
  return email.trim().toLowerCase() === env.DEMO_EMAIL!.trim().toLowerCase();
}

function processEnv(): Record<string, string | undefined> {
  try {
    return typeof process !== "undefined"
      ? (process.env as Record<string, string | undefined>)
      : {};
  } catch {
    return {};
  }
}

function mergeEnvSources(
  runtimeEnv?: Partial<AppEnv> | Record<string, string | undefined>,
): Record<string, string | undefined> {
  // When running on Cloudflare Workers, `cloudflare:workers` env holds the worker's
  // authoritative secrets & bindings — never let build-time `.env.local` values leak
  // through `import.meta.env` (e.g. studio secrets leaking into `--mode demo` builds).
  if (
    runtimeEnv &&
    ("ASSETS" in runtimeEnv ||
      "SESSION" in runtimeEnv ||
      "IMAGES" in runtimeEnv ||
      ("DATABASE_URL" in runtimeEnv && "APP_URL" in runtimeEnv))
  ) {
    return { ...runtimeEnv } as Record<string, string | undefined>;
  }
  return {
    ...(import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env,
    ...processEnv(),
    ...runtimeEnv,
  } as Record<string, string | undefined>;
}

export function readAppBrand(
  runtimeEnv?: Partial<AppEnv> | Record<string, string | undefined>,
): ResolvedAppBrand {
  return resolveAppBrand(mergeEnvSources(runtimeEnv));
}

export function readEnv(
  runtimeEnv?: Partial<AppEnv> | Record<string, string | undefined>,
): AppEnv {
  const merged = mergeEnvSources(runtimeEnv);

  const databaseUrl = merged.DATABASE_URL;
  const authBaseUrl = merged.NEON_AUTH_BASE_URL;
  const cookieSecret = merged.NEON_AUTH_COOKIE_SECRET;
  const appUrl = merged.APP_URL ?? merged.PUBLIC_APP_URL;

  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  if (!authBaseUrl) throw new Error("NEON_AUTH_BASE_URL is required");
  if (!cookieSecret || cookieSecret.length < 32) {
    throw new Error("NEON_AUTH_COOKIE_SECRET is required (32+ chars)");
  }
  if (!appUrl) throw new Error("APP_URL (or PUBLIC_APP_URL) is required");

  return {
    DATABASE_URL: databaseUrl,
    NEON_AUTH_BASE_URL: authBaseUrl,
    NEON_AUTH_COOKIE_SECRET: cookieSecret,
    TOKEN_ENCRYPTION_KEY: merged.TOKEN_ENCRYPTION_KEY,
    APP_URL: appUrl,
    TURNSTILE_SITE_KEY: merged.TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: merged.TURNSTILE_SECRET_KEY,
    INTAKE_WEBHOOK_SECRET: merged.INTAKE_WEBHOOK_SECRET,
    CF_ACCESS_TEAM_DOMAIN: merged.CF_ACCESS_TEAM_DOMAIN,
    CF_ACCESS_AUD: merged.CF_ACCESS_AUD,
    RESEND_API_KEY: merged.RESEND_API_KEY,
    RESEND_WEBHOOK_SECRET: merged.RESEND_WEBHOOK_SECRET,
    EMAIL_FROM: merged.EMAIL_FROM ?? "Simple CRM <onboarding@resend.dev>",
    EMAIL_REPLY_TO: merged.EMAIL_REPLY_TO,
    TWILIO_ACCOUNT_SID: merged.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: merged.TWILIO_AUTH_TOKEN,
    TWILIO_FROM_NUMBER: merged.TWILIO_FROM_NUMBER,
    PAYPAL_CLIENT_ID: merged.PAYPAL_CLIENT_ID,
    PAYPAL_CLIENT_SECRET: merged.PAYPAL_CLIENT_SECRET,
    PAYPAL_MODE: (merged.PAYPAL_MODE as "sandbox" | "live" | undefined) ?? "sandbox",
    SIGNWELL_API_KEY: merged.SIGNWELL_API_KEY,
    SIGNWELL_WEBHOOK_ID: merged.SIGNWELL_WEBHOOK_ID,
    SIGNWELL_TEST_MODE: merged.SIGNWELL_TEST_MODE,
    CRON_SECRET: merged.CRON_SECRET,
    GALLERY_WEBHOOK_SECRET: merged.GALLERY_WEBHOOK_SECRET,
    GOOGLE_CLIENT_ID: merged.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: merged.GOOGLE_CLIENT_SECRET,
    ALLOW_SIGNUP: merged.ALLOW_SIGNUP,
    APP_NAME: merged.APP_NAME,
    APP_LOGO_URL: merged.APP_LOGO_URL,
    APP_FAVICON_URL: merged.APP_FAVICON_URL,
    APP_FAVICON_ICO_URL: merged.APP_FAVICON_ICO_URL,
    APP_APPLE_TOUCH_ICON_URL: merged.APP_APPLE_TOUCH_ICON_URL,
    DEMO_LOGIN_ENABLED: merged.DEMO_LOGIN_ENABLED,
    DEMO_EMAIL: merged.DEMO_EMAIL,
    DEMO_PASSWORD: merged.DEMO_PASSWORD,
    DEMO_STUDIO_NAME: merged.DEMO_STUDIO_NAME,
  };
}
