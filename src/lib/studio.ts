import { sanitizePublicHttpsUrl } from "./security";

export type WorkspaceStudioInfo = {
  name: string;
  businessName?: string | null;
  legalName?: string | null;
  photographerName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  websiteUrl?: string | null;
  studioAddress?: string | null;
  instagramHandle?: string | null;
};

export type StudioMergeVars = {
  studioName: string;
  /** Alias for studioName so existing templates using {{businessName}} keep working */
  businessName: string;
  legalName: string;
  photographerName: string;
  studioEmail: string;
  studioPhone: string;
  studioWebsite: string;
  studioAddress: string;
  studioInstagram: string;
};

export type ContractMergeFieldMeta = {
  token: string;
  label: string;
  example: string;
};

export const CONTRACT_MERGE_FIELDS: readonly ContractMergeFieldMeta[] = [
  { token: "{{studioName}}", label: "Studio name", example: "Dylan M Howell Photography" },
  { token: "{{legalName}}", label: "Legal name", example: "Dylan M Howell Photography, LLC" },
  { token: "{{photographerName}}", label: "Photographer name", example: "Dylan Howell" },
  { token: "{{studioEmail}}", label: "Studio email", example: "hello@yourstudio.com" },
  { token: "{{studioPhone}}", label: "Studio phone", example: "(555) 123-4567" },
  { token: "{{studioWebsite}}", label: "Studio website", example: "https://yourstudio.com" },
  { token: "{{studioAddress}}", label: "Studio address", example: "123 Main St, Denver, CO 80202" },
  { token: "{{studioInstagram}}", label: "Instagram", example: "@yourstudio" },
  { token: "{{clientName}}", label: "Client name", example: "Alex Rivera" },
  { token: "{{eventDate}}", label: "Event date", example: "Saturday, October 17, 2026" },
  { token: "{{packageName}}", label: "Package name", example: "Wedding Photography" },
  { token: "{{selectedAddons}}", label: "Selected add-ons", example: "Engagement Session ($650.00)" },
  { token: "{{subtotal}}", label: "Subtotal", example: "$4,500.00" },
  { token: "{{taxLabel}}", label: "Tax label", example: "Sales tax" },
  { token: "{{taxAmount}}", label: "Tax amount", example: "$270.00" },
  { token: "{{packageTotal}}", label: "Total (with tax)", example: "$4,770.00" },
  { token: "{{paymentTerms}}", label: "Payment terms", example: "$1,500.00 retainer due to book" },
] as const;

export function resolveStudioName(
  workspace: Pick<WorkspaceStudioInfo, "name" | "businessName">,
): string {
  return workspace.businessName?.trim() || workspace.name;
}

/** Normalize a website URL (adds https:// when no scheme is provided) and validate it is public HTTPS. */
export function normalizeWebsiteUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  return sanitizePublicHttpsUrl(withScheme);
}

/** Normalize an Instagram handle or profile URL to a clean `@handle` string. */
export function normalizeInstagramHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  value = value.replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, "");
  value = value.split(/[/?#]/)[0]?.trim() ?? "";
  value = value.replace(/^@+/, "");
  if (!value) return null;
  return `@${value.slice(0, 59)}`;
}

export function instagramProfileUrl(handle: string | null | undefined): string | null {
  const normalized = normalizeInstagramHandle(handle);
  if (!normalized) return null;
  const username = normalized.slice(1);
  if (!/^[a-zA-Z0-9._]{1,30}$/.test(username)) return null;
  return `https://instagram.com/${username}`;
}

export function buildStudioMergeVars(workspace: WorkspaceStudioInfo): StudioMergeVars {
  const studioName = resolveStudioName(workspace);
  const legalName = workspace.legalName?.trim() || studioName;
  const photographerName = workspace.photographerName?.trim() || studioName;
  const studioWebsite =
    normalizeWebsiteUrl(workspace.websiteUrl) ?? workspace.websiteUrl?.trim() ?? "";
  const studioInstagram =
    normalizeInstagramHandle(workspace.instagramHandle) ??
    workspace.instagramHandle?.trim() ??
    "";

  return {
    studioName,
    businessName: studioName,
    legalName,
    photographerName,
    studioEmail: workspace.contactEmail?.trim() ?? "",
    studioPhone: workspace.contactPhone?.trim() ?? "",
    studioWebsite,
    studioAddress: workspace.studioAddress?.trim() ?? "",
    studioInstagram,
  };
}
