import { defineMiddleware } from "astro:middleware";
import {
  isCfAccessConfigured,
  verifyCloudflareAccessRequest,
} from "./lib/cf-access";
import { getCloudflareRuntimeEnv } from "./lib/request";
import { isTurnstileConfigured } from "./lib/turnstile";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const CF_ACCESS_PROTECTED_PREFIXES = [
  "/app",
  "/login",
  "/signup",
  "/api/auth/",
  "/api/settings/",
  "/api/clients",
  "/api/jobs",
  "/api/inquiries",
  "/api/proposals",
  "/api/scheduling",
  "/api/google",
] as const;

function isCfAccessProtectedPath(pathname: string): boolean {
  return CF_ACCESS_PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`) || (prefix.endsWith("/") && pathname.startsWith(prefix)),
  );
}

function buildCspHeader(opts: { https: boolean; turnstile: boolean }): string {
  const scriptSrc = opts.turnstile
    ? "script-src 'self' https://challenges.cloudflare.com"
    : "script-src 'self'";
  const frameSrc = opts.turnstile
    ? "frame-src https://challenges.cloudflare.com"
    : "frame-src 'none'";
  const directives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    frameSrc,
    "form-action 'self' https://www.paypal.com https://www.sandbox.paypal.com https://www.signwell.com https://app.signwell.com https://signwell.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ];
  if (opts.https) {
    directives.push("upgrade-insecure-requests");
  }
  return directives.join("; ");
}

function isSameOrigin(request: Request, url: URL): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin") {
    return false;
  }

  const originHeader = request.headers.get("origin");
  if (originHeader && originHeader !== "null") {
    return originHeader === url.origin;
  }

  if (secFetchSite === "same-origin") {
    return true;
  }

  const refererHeader = request.headers.get("referer");
  if (refererHeader) {
    try {
      return new URL(refererHeader).origin === url.origin;
    } catch {
      return false;
    }
  }

  return false;
}

function readOptionalSecurityEnv(
  cfEnv: Record<string, unknown>,
): {
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
} {
  // In Cloudflare Workers, runtime bindings/secrets from `cloudflare:workers` are
  // authoritative — never fall back to build-time `.env.local` values inlined into
  // `import.meta.env` (prevents studio secrets like CF_ACCESS_* leaking into demo builds).
  const hasRuntimeCfEnv = Object.keys(cfEnv).length > 0;
  if (hasRuntimeCfEnv) {
    const pickCf = (k: string): string | undefined => {
      const val = cfEnv[k];
      return typeof val === "string" && val.trim() ? val : undefined;
    };
    return {
      TURNSTILE_SITE_KEY: pickCf("TURNSTILE_SITE_KEY"),
      TURNSTILE_SECRET_KEY: pickCf("TURNSTILE_SECRET_KEY"),
      CF_ACCESS_TEAM_DOMAIN: pickCf("CF_ACCESS_TEAM_DOMAIN"),
      CF_ACCESS_AUD: pickCf("CF_ACCESS_AUD"),
    };
  }

  const proc =
    typeof process !== "undefined"
      ? (process.env as Record<string, string | undefined>)
      : {};
  const meta = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};
  const pick = (k: string): string | undefined => {
    if (proc[k]) return proc[k];
    if (meta[k]) return meta[k];
    return undefined;
  };
  return {
    TURNSTILE_SITE_KEY: pick("TURNSTILE_SITE_KEY"),
    TURNSTILE_SECRET_KEY: pick("TURNSTILE_SECRET_KEY"),
    CF_ACCESS_TEAM_DOMAIN: pick("CF_ACCESS_TEAM_DOMAIN"),
    CF_ACCESS_AUD: pick("CF_ACCESS_AUD"),
  };
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url } = context;
  const pathname = url.pathname;

  const cfEnv = (await getCloudflareRuntimeEnv()) as Record<string, unknown>;
  const secEnv = readOptionalSecurityEnv(cfEnv);

  // Defense-in-depth Cloudflare Zero Trust Access JWT enforcement on studio routes
  // when CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are configured.
  if (isCfAccessConfigured(secEnv) && isCfAccessProtectedPath(pathname)) {
    const verified = await verifyCloudflareAccessRequest(request, secEnv);
    if (!verified.ok) {
      return new Response("Forbidden (Cloudflare Access verification required)", {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      });
    }
  }

  // Defense-in-depth CSRF Origin verification on state-changing requests.
  // Webhooks, Bearer-authenticated cron endpoints, and the public website inquiry
  // intake (posted cross-origin from the studio's own site) are exempt.
  const exemptCsrf =
    pathname.startsWith("/api/webhooks/") ||
    pathname.startsWith("/api/cron/") ||
    pathname.startsWith("/api/intake/");
  if (STATE_CHANGING_METHODS.has(request.method.toUpperCase()) && !exemptCsrf) {
    if (!isSameOrigin(request, url)) {
      return new Response("Forbidden (invalid origin)", { status: 403 });
    }
  }

  const response = await next();
  const headers = new Headers(response.headers);

  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  // Critical for /c/[token]: never leak client portal tokens via cross-origin Referer,
  // while keeping same-origin form POSTs sending a real Origin header instead of `Origin: null`.
  if (!headers.has("Referrer-Policy")) {
    headers.set("Referrer-Policy", "same-origin");
  }
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set(
    "Content-Security-Policy",
    buildCspHeader({
      https: url.protocol === "https:",
      turnstile: isTurnstileConfigured(secEnv),
    }),
  );

  if (url.protocol === "https:") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }

  if (
    pathname.startsWith("/app") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/signup") ||
    pathname.startsWith("/c/") ||
    pathname.startsWith("/book/") ||
    pathname.startsWith("/api/")
  ) {
    headers.set("Cache-Control", "no-store");
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});
