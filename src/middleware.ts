import { defineMiddleware } from "astro:middleware";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "form-action 'self' https://www.paypal.com https://www.sandbox.paypal.com https://www.signwell.com https://app.signwell.com https://signwell.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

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

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url } = context;
  const pathname = url.pathname;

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
  // Critical for /c/[token]: never leak client portal tokens via cross-origin Referer,
  // while keeping same-origin form POSTs sending a real Origin header instead of `Origin: null`.
  if (!headers.has("Referrer-Policy")) {
    headers.set("Referrer-Policy", "same-origin");
  }
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Content-Security-Policy", CSP_HEADER);

  if (url.protocol === "https:") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }

  if (
    pathname.startsWith("/app") ||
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
