import { escapeHtml, sanitizePublicHttpsUrl } from "./security";
import {
  instagramProfileUrl,
  normalizeInstagramHandle,
  normalizeWebsiteUrl,
  type WorkspaceStudioInfo,
} from "./studio";

/** Curated Google Fonts for studio branding (client portal + emails). */

export type BrandFont = {
  id: string;
  label: string;
  /** CSS font-family stack */
  family: string;
  /** Google Fonts family name for CSS2 API */
  googleFamily: string;
  weights: string;
};

export const HEADING_FONTS: BrandFont[] = [
  {
    id: "fraunces",
    label: "Fraunces",
    family: '"Fraunces", Georgia, serif',
    googleFamily: "Fraunces:opsz,wght@9..144,500;9..144,650",
    weights: "500;650",
  },
  {
    id: "playfair",
    label: "Playfair Display",
    family: '"Playfair Display", Georgia, serif',
    googleFamily: "Playfair+Display:wght@500;700",
    weights: "500;700",
  },
  {
    id: "cormorant",
    label: "Cormorant Garamond",
    family: '"Cormorant Garamond", Georgia, serif',
    googleFamily: "Cormorant+Garamond:wght@500;600;700",
    weights: "500;600;700",
  },
  {
    id: "libre-baskerville",
    label: "Libre Baskerville",
    family: '"Libre Baskerville", Georgia, serif',
    googleFamily: "Libre+Baskerville:wght@400;700",
    weights: "400;700",
  },
  {
    id: "lora",
    label: "Lora",
    family: '"Lora", Georgia, serif',
    googleFamily: "Lora:wght@500;600;700",
    weights: "500;600;700",
  },
  {
    id: "dm-serif",
    label: "DM Serif Display",
    family: '"DM Serif Display", Georgia, serif',
    googleFamily: "DM+Serif+Display",
    weights: "400",
  },
];

export const BODY_FONTS: BrandFont[] = [
  {
    id: "source-sans-3",
    label: "Source Sans 3",
    family: '"Source Sans 3", "Segoe UI", sans-serif',
    googleFamily: "Source+Sans+3:wght@400;550;650;700",
    weights: "400;550;650;700",
  },
  {
    id: "dm-sans",
    label: "DM Sans",
    family: '"DM Sans", "Segoe UI", sans-serif',
    googleFamily: "DM+Sans:wght@400;500;600;700",
    weights: "400;500;600;700",
  },
  {
    id: "nunito-sans",
    label: "Nunito Sans",
    family: '"Nunito Sans", "Segoe UI", sans-serif',
    googleFamily: "Nunito+Sans:wght@400;600;700",
    weights: "400;600;700",
  },
  {
    id: "lato",
    label: "Lato",
    family: '"Lato", "Segoe UI", sans-serif',
    googleFamily: "Lato:wght@400;700",
    weights: "400;700",
  },
  {
    id: "karla",
    label: "Karla",
    family: '"Karla", "Segoe UI", sans-serif',
    googleFamily: "Karla:wght@400;500;600;700",
    weights: "400;500;600;700",
  },
  {
    id: "work-sans",
    label: "Work Sans",
    family: '"Work Sans", "Segoe UI", sans-serif',
    googleFamily: "Work+Sans:wght@400;500;600;700",
    weights: "400;500;600;700",
  },
];

const DEFAULT_ACCENT = "#0f766e";
const DEFAULT_BACKGROUND = "#f7f4ef";
const DEFAULT_HEADING = HEADING_FONTS[0]!;
const DEFAULT_BODY = BODY_FONTS[0]!;

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export type WorkspaceBrandFields = {
  brandLogoUrl: string | null;
  brandAccentColor: string | null;
  brandBackgroundColor: string | null;
  brandHeadingFont: string | null;
  brandBodyFont: string | null;
};

export type ResolvedBrand = {
  logoUrl: string | null;
  accentColor: string;
  backgroundColor: string;
  headingFont: BrandFont;
  bodyFont: BrandFont;
};

export function isValidHexColor(value: string): boolean {
  return HEX_RE.test(value.trim());
}

/** Normalize #abc → #aabbcc; returns null if invalid. */
export function normalizeHexColor(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!HEX_RE.test(trimmed)) return null;
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

export function findHeadingFont(id: string | null | undefined): BrandFont {
  return HEADING_FONTS.find((f) => f.id === id) ?? DEFAULT_HEADING;
}

export function findBodyFont(id: string | null | undefined): BrandFont {
  return BODY_FONTS.find((f) => f.id === id) ?? DEFAULT_BODY;
}

export function resolveBrand(workspace: WorkspaceBrandFields): ResolvedBrand {
  return {
    logoUrl: sanitizePublicHttpsUrl(workspace.brandLogoUrl),
    accentColor: normalizeHexColor(workspace.brandAccentColor) ?? DEFAULT_ACCENT,
    backgroundColor:
      normalizeHexColor(workspace.brandBackgroundColor) ?? DEFAULT_BACKGROUND,
    headingFont: findHeadingFont(workspace.brandHeadingFont),
    bodyFont: findBodyFont(workspace.brandBodyFont),
  };
}

export function googleFontsHref(brand: ResolvedBrand): string {
  const families = [brand.headingFont.googleFamily, brand.bodyFont.googleFamily];
  return `https://fonts.googleapis.com/css2?${families
    .map((f) => `family=${f}`)
    .join("&")}&display=swap`;
}

/** Inline CSS variable overrides for the client portal. */
export function brandCssVariables(brand: ResolvedBrand): string {
  return `
    --font-sans: ${brand.bodyFont.family};
    --font-display: ${brand.headingFont.family};
    --color-accent: ${brand.accentColor};
    --color-accent-hover: color-mix(in oklab, ${brand.accentColor} 82%, white);
    --color-paper: ${brand.backgroundColor};
    --color-paper-elevated: color-mix(in oklab, ${brand.backgroundColor} 70%, white);
    --color-booked: ${brand.accentColor};
  `.trim();
}

function renderBrandedEmailFooterHtml(
  studioInfo: WorkspaceStudioInfo | undefined,
  accentColor: string,
): string {
  if (!studioInfo) return "";

  const legalName = studioInfo.legalName?.trim() || "";
  const photographerName = studioInfo.photographerName?.trim() || "";
  const email = studioInfo.contactEmail?.trim() || "";
  const phone = studioInfo.contactPhone?.trim() || "";
  const website = normalizeWebsiteUrl(studioInfo.websiteUrl);
  const instagram = normalizeInstagramHandle(studioInfo.instagramHandle);
  const instagramUrl = instagramProfileUrl(instagram);
  const address = studioInfo.studioAddress?.trim() || "";

  const topLineParts = [legalName, photographerName].filter(Boolean);
  const contactParts: string[] = [];
  if (email) {
    contactParts.push(
      `<a href="mailto:${escapeAttr(email)}" style="color:${accentColor};text-decoration:none;">${escapeHtml(email)}</a>`,
    );
  }
  if (phone) {
    contactParts.push(escapeHtml(phone));
  }
  if (website) {
    const label = website.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
    contactParts.push(
      `<a href="${escapeAttr(website)}" style="color:${accentColor};text-decoration:none;">${escapeHtml(label)}</a>`,
    );
  }
  if (instagram) {
    contactParts.push(
      instagramUrl
        ? `<a href="${escapeAttr(instagramUrl)}" style="color:${accentColor};text-decoration:none;">${escapeHtml(instagram)}</a>`
        : escapeHtml(instagram),
    );
  }

  if (!topLineParts.length && !contactParts.length && !address) {
    return "";
  }

  const lines: string[] = [];
  if (topLineParts.length) {
    lines.push(
      `<p style="margin:0 0 4px;font-weight:600;color:#44403c;">${escapeHtml(topLineParts.join(" · "))}</p>`,
    );
  }
  if (contactParts.length) {
    lines.push(`<p style="margin:0 0 4px;">${contactParts.join(" &middot; ")}</p>`);
  }
  if (address) {
    lines.push(
      `<p style="margin:0;">${escapeHtml(address).replace(/\r?\n/g, "<br />")}</p>`,
    );
  }

  return `<div style="margin:28px 0 0;padding:16px 0 0;border-top:1px solid #e7e5e4;font-size:12px;color:#78716c;line-height:1.5;">${lines.join("\n")}</div>`;
}

export function wrapBrandedEmailHtml(opts: {
  brand: ResolvedBrand;
  studioName: string;
  bodyHtml: string;
  studioInfo?: WorkspaceStudioInfo;
}): string {
  const { brand, studioName, bodyHtml, studioInfo } = opts;
  const logo = brand.logoUrl
    ? `<img src="${escapeAttr(brand.logoUrl)}" alt="${escapeAttr(studioName)}" width="160" style="display:block;max-width:160px;height:auto;margin:0 0 16px;" />`
    : "";
  const footerHtml = renderBrandedEmailFooterHtml(studioInfo, brand.accentColor);

  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:${brand.backgroundColor};">
  <div style="max-width:560px;margin:0 auto;padding:32px 20px;font-family:${brand.bodyFont.family};color:#1c1917;line-height:1.5;">
    ${logo}
    <p style="margin:0 0 20px;font-family:${brand.headingFont.family};font-size:20px;font-weight:600;color:${brand.accentColor};">${escapeHtml(studioName)}</p>
    ${bodyHtml}
    ${footerHtml}
  </div>
</body>
</html>`;
}

export function brandedPortalLink(href: string, label: string, accentColor: string): string {
  return `<p style="margin:24px 0 0;"><a href="${escapeAttr(href)}" style="display:inline-block;background:${accentColor};color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600;">${escapeHtml(label)}</a></p>`;
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}
