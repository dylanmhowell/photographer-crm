import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_APP_NAME,
  DEFAULT_FAVICON_URL,
  inferIconMimeType,
  resolveAppBrand,
  sanitizeBrandAssetUrl,
} from "../src/lib/app-brand";

describe("sanitizeBrandAssetUrl", () => {
  it("accepts public HTTPS URLs and safe root-relative paths", () => {
    assert.equal(
      sanitizeBrandAssetUrl("https://dylanmhowell.com/brand/eagle.svg"),
      "https://dylanmhowell.com/brand/eagle.svg",
    );
    assert.equal(sanitizeBrandAssetUrl("/favicon.svg"), "/favicon.svg");
    assert.equal(
      sanitizeBrandAssetUrl("  /brand/eagle.svg?v=1  "),
      "/brand/eagle.svg?v=1",
    );
  });

  it("rejects protocol-relative, non-HTTPS, private, and malformed URLs", () => {
    assert.equal(sanitizeBrandAssetUrl("//evil.example/logo.svg"), null);
    assert.equal(sanitizeBrandAssetUrl("http://dylanmhowell.com/favicon.svg"), null);
    assert.equal(sanitizeBrandAssetUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeBrandAssetUrl("data:image/svg+xml,<svg/>"), null);
    assert.equal(sanitizeBrandAssetUrl("https://127.0.0.1/logo.svg"), null);
    assert.equal(sanitizeBrandAssetUrl("/bad path/logo.svg"), null);
    assert.equal(sanitizeBrandAssetUrl(""), null);
    assert.equal(sanitizeBrandAssetUrl(undefined), null);
  });
});

describe("inferIconMimeType", () => {
  it("infers MIME types ignoring query strings", () => {
    assert.equal(
      inferIconMimeType("https://dylanmhowell.com/favicon.svg?v=2"),
      "image/svg+xml",
    );
    assert.equal(inferIconMimeType("/apple-touch-icon.png"), "image/png");
    assert.equal(inferIconMimeType("https://dylanmhowell.com/favicon.ico"), "image/x-icon");
    assert.equal(inferIconMimeType("https://example.com/icon"), null);
  });
});

describe("resolveAppBrand", () => {
  it("returns Simple CRM defaults when branding env vars are unset", () => {
    assert.deepEqual(resolveAppBrand({}), {
      name: DEFAULT_APP_NAME,
      logoUrl: null,
      faviconUrl: DEFAULT_FAVICON_URL,
      faviconType: "image/svg+xml",
      faviconIcoUrl: null,
      appleTouchIconUrl: null,
    });
  });

  it("resolves custom studio branding from env vars", () => {
    assert.deepEqual(
      resolveAppBrand({
        APP_NAME: "  Dylan M Howell  ",
        APP_LOGO_URL: "https://dylanmhowell.com/brand/eagle.svg",
        APP_FAVICON_URL: "https://dylanmhowell.com/favicon.svg",
        APP_FAVICON_ICO_URL: "https://dylanmhowell.com/favicon.ico",
        APP_APPLE_TOUCH_ICON_URL: "https://dylanmhowell.com/apple-touch-icon.png",
      }),
      {
        name: "Dylan M Howell",
        logoUrl: "https://dylanmhowell.com/brand/eagle.svg",
        faviconUrl: "https://dylanmhowell.com/favicon.svg",
        faviconType: "image/svg+xml",
        faviconIcoUrl: "https://dylanmhowell.com/favicon.ico",
        appleTouchIconUrl: "https://dylanmhowell.com/apple-touch-icon.png",
      },
    );
  });

  it("falls back to default favicon when APP_FAVICON_URL is invalid", () => {
    const resolved = resolveAppBrand({
      APP_FAVICON_URL: "javascript:alert(1)",
      APP_LOGO_URL: "http://insecure.example/logo.svg",
    });
    assert.equal(resolved.faviconUrl, DEFAULT_FAVICON_URL);
    assert.equal(resolved.faviconType, "image/svg+xml");
    assert.equal(resolved.logoUrl, null);
  });
});
