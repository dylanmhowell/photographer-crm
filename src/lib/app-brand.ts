import { sanitizePublicHttpsUrl } from "./security";

export const DEFAULT_APP_NAME = "Simple CRM";
export const DEFAULT_FAVICON_URL = "/favicon.svg";

export type AppBrandEnv = {
  APP_NAME?: string;
  APP_LOGO_URL?: string;
  APP_FAVICON_URL?: string;
  APP_FAVICON_ICO_URL?: string;
  APP_APPLE_TOUCH_ICON_URL?: string;
};

export type ResolvedAppBrand = {
  name: string;
  logoUrl: string | null;
  faviconUrl: string;
  faviconType: string | null;
  faviconIcoUrl: string | null;
  appleTouchIconUrl: string | null;
};

/**
 * Validate a deployment-level brand asset URL (logo or favicon):
 * allows either a safe root-relative path (`/brand/eagle.svg`) or a public HTTPS URL.
 */
export function sanitizeBrandAssetUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || /[\s\u0000-\u001f\\]/.test(trimmed)) {
      return null;
    }
    return trimmed;
  }

  return sanitizePublicHttpsUrl(trimmed);
}

export function inferIconMimeType(url: string): string | null {
  try {
    const pathname = new URL(url, "https://example.invalid").pathname.toLowerCase();
    if (pathname.endsWith(".svg")) return "image/svg+xml";
    if (pathname.endsWith(".png")) return "image/png";
    if (pathname.endsWith(".ico")) return "image/x-icon";
    if (pathname.endsWith(".webp")) return "image/webp";
    return null;
  } catch {
    return null;
  }
}

export function resolveAppBrand(
  env?: Partial<AppBrandEnv> | Record<string, string | undefined>,
): ResolvedAppBrand {
  const name = env?.APP_NAME?.trim().slice(0, 80) || DEFAULT_APP_NAME;
  const logoUrl = sanitizeBrandAssetUrl(env?.APP_LOGO_URL);
  const faviconUrl =
    sanitizeBrandAssetUrl(env?.APP_FAVICON_URL) ?? DEFAULT_FAVICON_URL;
  const faviconIcoUrl = sanitizeBrandAssetUrl(env?.APP_FAVICON_ICO_URL);
  const appleTouchIconUrl = sanitizeBrandAssetUrl(env?.APP_APPLE_TOUCH_ICON_URL);

  return {
    name,
    logoUrl,
    faviconUrl,
    faviconType: inferIconMimeType(faviconUrl),
    faviconIcoUrl,
    appleTouchIconUrl,
  };
}
