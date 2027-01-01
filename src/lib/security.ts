/** Shared cryptographic, URL, input, and rate-limiting helpers. */

const RATE_LIMIT_MAX_BUCKETS = 2_000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

/**
 * Best-effort per-isolate sliding-window rate limiter.
 * Pair with Cloudflare WAF Rate Limiting rules for global edge enforcement.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const existing = rateBuckets.get(key);

  if (!existing || existing.resetAt <= now) {
    // Bound memory usage inside long-lived Workers isolates.
    if (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
      for (const [k, v] of rateBuckets) {
        if (v.resetAt <= now) rateBuckets.delete(k);
      }
      if (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey) rateBuckets.delete(oldestKey);
      }
    }

    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export type RateLimitKvLike = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};

/**
 * Distributed edge rate limiter backed by Cloudflare KV (when bound) with fast L1
 * in-memory protection. Gracefully falls back to in-memory limiting in local dev/tests
 * or if KV is temporarily unavailable.
 */
export async function checkEdgeRateLimit(
  kv: RateLimitKvLike | null | undefined,
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const local = checkRateLimit(key, limit, windowMs);
  if (!local.allowed) return local;
  if (!kv) return local;

  const windowSec = Math.max(60, Math.ceil(windowMs / 1000));
  const bucketIndex = Math.floor(Date.now() / windowMs);
  const kvKey = `rl:v1:${key}:${bucketIndex}`;

  try {
    const raw = await kv.get(kvKey);
    const current = raw ? Number.parseInt(raw, 10) : 0;
    const safeCount = Number.isFinite(current) && current > 0 ? current : 0;
    if (safeCount >= limit) {
      const nextBucketMs = (bucketIndex + 1) * windowMs;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((nextBucketMs - Date.now()) / 1000)),
      };
    }
    await kv.put(kvKey, String(safeCount + 1), {
      expirationTtl: windowSec + 60,
    });
  } catch (err) {
    console.error("KV rate limit check failed; falling back to local limiter", err);
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

/** Extract the best client IP header for rate limiting and signature audit logs. */
export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  return "unknown";
}

/** Constant-time string equality using SHA-256 digests so length doesn't leak timing. */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i]! ^ bytesB[i]!;
  }
  return diff === 0;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::" ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:0" ||
    host === "0:0:0:0:0:0:0:1" ||
    /^fe[89ab][0-9a-f]:/.test(host) ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    // Block IPv4-mapped / IPv4-compatible IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    host.startsWith("::ffff:") ||
    host.startsWith("0:0:0:0:0:ffff:")
  ) {
    return true;
  }

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  return false;
}

/** Validate user-supplied image/logo URLs: public HTTPS only, no embedded credentials. */
export function sanitizePublicHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrLocalHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Ensure external redirects only point to allowlisted HTTPS hosts. */
export function isAllowedRedirectUrl(
  raw: string | null | undefined,
  allowedHosts: readonly string[],
): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return allowedHosts.some((allowed) => {
      const normalized = allowed.toLowerCase();
      return host === normalized || host.endsWith(`.${normalized}`);
    });
  } catch {
    return false;
  }
}

export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

/**
 * Wrapper around `fetch` that enforces an abort timeout while respecting any
 * caller-supplied `init.signal`. Compatible with Cloudflare Workers and Node.
 */
export async function fetchWithTimeout(
  input: string | URL | Request,
  init: RequestInit = {},
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const ms = Math.max(1, timeoutMs);
  const controller = new AbortController();
  const callerSignal = init.signal;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(
      new DOMException(`Request timed out after ${ms}ms`, "TimeoutError"),
    );
  }, ms);

  try {
    return await fetchImpl(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

/**
 * Fetch a validated public HTTPS URL while verifying every redirect hop BEFORE following it,
 * preventing SSRF / HTTP-downgrade bypasses via 3xx redirects.
 */
export async function fetchPublicHttps(
  rawUrl: string,
  init: Omit<RequestInit, "redirect"> = {},
  maxRedirects = 4,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<{ response: Response; finalUrl: string } | null> {
  let currentUrl = sanitizePublicHttpsUrl(rawUrl);
  if (!currentUrl) return null;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchWithTimeout(
      currentUrl,
      { ...init, redirect: "manual" },
      timeoutMs,
    );
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      try {
        await res.body?.cancel();
      } catch {
        // Ignore body cancel errors on redirect responses.
      }
      if (!location || hop === maxRedirects) return null;
      let resolved: string;
      try {
        resolved = new URL(location, currentUrl).toString();
      } catch {
        return null;
      }
      const nextSafe = sanitizePublicHttpsUrl(resolved);
      if (!nextSafe) return null;
      currentUrl = nextSafe;
      continue;
    }
    return { response: res, finalUrl: currentUrl };
  }

  return null;
}

const validTimeZoneCache = new Map<string, boolean>();

/** Validate an IANA timezone identifier (prevents RangeError DoS in Intl formatting). */
export function isValidTimeZone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 100) return false;
  const cached = validTimeZoneCache.get(trimmed);
  if (cached !== undefined) return cached;
  let valid = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    valid = true;
  } catch {
    valid = false;
  }
  if (validTimeZoneCache.size >= 256) validTimeZoneCache.clear();
  validTimeZoneCache.set(trimmed, valid);
  return valid;
}
