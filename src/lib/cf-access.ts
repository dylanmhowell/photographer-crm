import type { AppEnv } from "./env";
import { fetchWithTimeout } from "./security";

type JwkKey = JsonWebKey & { kid?: string; kty?: string; alg?: string };

const JWKS_CACHE_TTL_MS = 10 * 60_000;
const jwksCache = new Map<string, { fetchedAt: number; keys: JwkKey[] }>();

export function normalizeCfAccessTeamDomain(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
  if (!cleaned || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function isCfAccessConfigured(
  env: Pick<AppEnv, "CF_ACCESS_TEAM_DOMAIN" | "CF_ACCESS_AUD">,
): boolean {
  return Boolean(
    normalizeCfAccessTeamDomain(env.CF_ACCESS_TEAM_DOMAIN) &&
      env.CF_ACCESS_AUD?.trim(),
  );
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeJwtPart<T>(part: string): T | null {
  try {
    const json = new TextDecoder().decode(base64UrlToUint8Array(part));
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

async function fetchAccessJwks(teamDomain: string): Promise<JwkKey[]> {
  const now = Date.now();
  const cached = jwksCache.get(teamDomain);
  if (cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }

  const res = await fetchWithTimeout(`https://${teamDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access certs (${res.status})`);
  }
  const data = (await res.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  if (jwksCache.size >= 8) jwksCache.clear();
  jwksCache.set(teamDomain, { fetchedAt: now, keys });
  return keys;
}

/**
 * Defense-in-depth verification of the `Cf-Access-Jwt-Assertion` header when
 * `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are configured.
 * Ensures direct Worker hits cannot bypass Cloudflare Zero Trust Access policies.
 */
export async function verifyCloudflareAccessRequest(
  request: Request,
  env: Pick<AppEnv, "CF_ACCESS_TEAM_DOMAIN" | "CF_ACCESS_AUD">,
): Promise<{ ok: boolean; email?: string }> {
  const teamDomain = normalizeCfAccessTeamDomain(env.CF_ACCESS_TEAM_DOMAIN);
  const aud = env.CF_ACCESS_AUD?.trim();
  if (!teamDomain || !aud) {
    return { ok: true };
  }

  const jwt = request.headers.get("cf-access-jwt-assertion")?.trim();
  if (!jwt) return { ok: false };

  const parts = jwt.split(".");
  if (parts.length !== 3) return { ok: false };
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  const header = decodeJwtPart<{ alg?: string; kid?: string }>(headerB64);
  const payload = decodeJwtPart<{
    aud?: string | string[];
    iss?: string;
    exp?: number;
    nbf?: number;
    email?: string;
  }>(payloadB64);

  if (!header || !payload || header.alg !== "RS256" || !header.kid) {
    return { ok: false };
  }

  const expectedIss = `https://${teamDomain}`;
  if (payload.iss !== expectedIss) return { ok: false };

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];
  if (!audList.includes(aud)) return { ok: false };

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) return { ok: false };
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 60) return { ok: false };

  try {
    let keys = await fetchAccessJwks(teamDomain);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      // Force one refresh on unknown kid (key rotation)
      jwksCache.delete(teamDomain);
      keys = await fetchAccessJwks(teamDomain);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) return { ok: false };

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sigBytes = base64UrlToUint8Array(sigB64);
    const dataBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      sigBytes as BufferSource,
      dataBytes,
    );
    return valid ? { ok: true, email: payload.email } : { ok: false };
  } catch (err) {
    console.error("Cloudflare Access JWT verification error", err);
    return { ok: false };
  }
}
