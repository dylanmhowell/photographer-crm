import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, notInArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  bookings,
  callSlotInvites,
  clients,
  inquiries,
  jobs,
  type CallSlotOffer,
  type Inquiry,
  type InquiryDateCheck,
  type InquiryStatus,
  type MessageTemplate,
  type workspaces,
} from "../db/schema";
import { brandedPortalLink, resolveBrand, wrapBrandedEmailHtml } from "./brand";
import { sendEmail } from "./email";
import type { AppEnv } from "./env";
import { getExternalBusyIntervals } from "./google-calendar";
import { createClientToken, createId } from "./id";
import { computeAvailability, getPrimaryCallBookingType } from "./scheduling";
import { escapeHtml } from "./security";
import { isTwilioConfigured, normalizePhone, sendSms } from "./sms";
import {
  addDaysToDateKey,
  formatDateHeadingInTz,
  parseDateKey,
  formatTimeInTz,
  utcToZonedParts,
  zonedWallTimeToUtc,
} from "./solar";
import { buildStudioMergeVars, resolveStudioName } from "./studio";
import { listWorkspaceTemplates, renderEmailSubject, renderMessageText } from "./templates";
import { recordProposalEvent } from "./tracking";

type WorkspaceRow = typeof workspaces.$inferSelect;

// --- Sources -----------------------------------------------------------------

export const INQUIRY_SOURCES = [
  { key: "website", label: "Website" },
  { key: "google", label: "Google" },
  { key: "instagram", label: "Instagram" },
  { key: "facebook", label: "Facebook" },
  { key: "tiktok", label: "TikTok" },
  { key: "pinterest", label: "Pinterest" },
  { key: "the_knot", label: "The Knot" },
  { key: "wedding_wire", label: "WeddingWire" },
  { key: "referral", label: "Friend / referral" },
  { key: "past_client", label: "Past client" },
  { key: "vendor", label: "Venue / vendor" },
  { key: "other", label: "Other" },
] as const;

export type InquirySourceKey = (typeof INQUIRY_SOURCES)[number]["key"];

const SOURCE_KEYS = new Set<string>(INQUIRY_SOURCES.map((s) => s.key));

const SOURCE_PATTERNS: [RegExp, InquirySourceKey][] = [
  [/insta|\big\b/i, "instagram"],
  [/facebook|\bfb\b|\bmeta\b/i, "facebook"],
  [/tik ?tok/i, "tiktok"],
  [/pinterest|\bpin\b/i, "pinterest"],
  [/knot/i, "the_knot"],
  [/wedding ?wire/i, "wedding_wire"],
  [/google|search|bing|yahoo|duckduckgo/i, "google"],
  [/past client|previous client|worked with you|repeat/i, "past_client"],
  [/venue|planner|vendor|coordinator|florist|dj\b/i, "vendor"],
  [/friend|referr|family|word of mouth|recommend/i, "referral"],
  [/website|web site|blog/i, "website"],
];

export function inquirySourceLabel(key: string | null | undefined): string {
  return INQUIRY_SOURCES.find((s) => s.key === key)?.label ?? "Other";
}

/** Map a free-text "how did you hear about us" answer or UTM value to a known source key. */
export function normalizeInquirySource(raw: string | null | undefined): InquirySourceKey | null {
  const value = raw?.trim();
  if (!value) return null;
  const asKey = value.toLowerCase().replace(/[\s-]+/g, "_");
  if (SOURCE_KEYS.has(asKey)) return asKey as InquirySourceKey;
  for (const [pattern, key] of SOURCE_PATTERNS) {
    if (pattern.test(value)) return key;
  }
  return null;
}

function sourceFromReferrer(referrer: string | null | undefined): InquirySourceKey | null {
  if (!referrer) return null;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    if (/(^|\.)instagram\.com$|(^|\.)l\.instagram\.com$/.test(host)) return "instagram";
    if (/(^|\.)facebook\.com$|(^|\.)fb\.com$|(^|\.)l\.facebook\.com$/.test(host)) return "facebook";
    if (/(^|\.)tiktok\.com$/.test(host)) return "tiktok";
    if (/(^|\.)pinterest\./.test(host)) return "pinterest";
    if (/(^|\.)theknot\.com$/.test(host)) return "the_knot";
    if (/(^|\.)weddingwire\.com$/.test(host)) return "wedding_wire";
    if (/(^|\.)google\.|(^|\.)bing\.com$|(^|\.)duckduckgo\.com$|(^|\.)yahoo\.com$/.test(host)) {
      return "google";
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Best source attribution: explicit answer → UTM source → landing referrer → fallback.
 * Explicit answers that don't match a known source are kept as "other" + detail.
 */
export function detectInquirySource(input: {
  explicit?: string | null;
  utmSource?: string | null;
  referrer?: string | null;
  fallback?: InquirySourceKey;
}): { source: InquirySourceKey; detail: string | null } {
  const explicit = input.explicit?.trim() || null;
  const fromExplicit = normalizeInquirySource(explicit);
  if (fromExplicit) return { source: fromExplicit, detail: explicit };
  const fromUtm = normalizeInquirySource(input.utmSource);
  if (fromUtm) return { source: fromUtm, detail: explicit ?? `utm_source=${input.utmSource}` };
  const fromReferrer = sourceFromReferrer(input.referrer);
  if (fromReferrer) return { source: fromReferrer, detail: explicit ?? input.referrer ?? null };
  if (explicit) return { source: "other", detail: explicit };
  return { source: input.fallback ?? "website", detail: null };
}

// --- Status ------------------------------------------------------------------

export const INQUIRY_STATUS_META: Record<InquiryStatus, { label: string; className: string }> = {
  new: { label: "Needs reply", className: "bg-amber-100 text-amber-900" },
  replied: { label: "Replied", className: "bg-sky-100 text-sky-900" },
  call_booked: { label: "Call booked", className: "bg-purple-100 text-purple-900" },
  booked: { label: "Booked", className: "bg-teal-100 text-teal-900" },
  lost: { label: "Lost", className: "bg-stone-200 text-stone-700" },
  spam: { label: "Spam", className: "bg-stone-200 text-stone-500" },
};

export const DATE_CHECK_META: Record<
  InquiryDateCheck["status"],
  { label: string; className: string }
> = {
  available: { label: "Date open", className: "bg-teal-100 text-teal-900" },
  tentative: { label: "Open · other leads", className: "bg-amber-100 text-amber-900" },
  conflict: { label: "Calendar conflict", className: "bg-amber-100 text-amber-900" },
  booked: { label: "Already booked", className: "bg-rose-100 text-rose-900" },
  unknown: { label: "No date given", className: "bg-stone-200 text-stone-700" },
};

export function isInquiryBooked(inquiry: {
  status: InquiryStatus;
  job?: { status: string } | null;
}): boolean {
  if (inquiry.status === "spam" || inquiry.status === "lost") {
    return false;
  }
  return (
    inquiry.status === "booked" ||
    inquiry.job?.status === "booked" ||
    inquiry.job?.status === "completed"
  );
}

// --- Parsing website form payloads ---------------------------------------------

const FIELD_ALIASES = {
  name: ["name", "full_name", "fullname", "your_name", "contact_name"],
  firstName: ["first_name", "firstname", "fname", "first"],
  lastName: ["last_name", "lastname", "lname", "last"],
  partnerName: ["partner_name", "partnername", "fiance", "fiancee", "partner", "spouse_name"],
  email: ["email", "email_address", "your_email", "e_mail", "mail"],
  phone: ["phone", "phone_number", "tel", "telephone", "mobile", "cell", "your_phone"],
  eventType: ["event_type", "eventtype", "type", "session_type", "service", "inquiry_type", "shoot_type"],
  eventDate: ["event_date", "eventdate", "wedding_date", "weddingdate", "date", "session_date", "preferred_date"],
  location: ["location", "venue", "event_location", "venue_name", "city"],
  message: ["message", "details", "notes", "comments", "comment", "about", "tell_me_more", "your_message", "body"],
  source: ["source", "how_did_you_hear", "how_heard", "hear_about", "heard_about", "referral_source", "lead_source", "how_did_you_find_me", "how_did_you_find_us"],
  utmSource: ["utm_source"],
  utmMedium: ["utm_medium"],
  utmCampaign: ["utm_campaign"],
  referrer: ["referrer", "referer", "landing_referrer"],
  landingPage: ["landing_page", "page_url", "page", "url"],
} as const;

const HONEYPOT_FIELDS = ["company_website", "_gotcha", "hp_website", "website_hp", "_honey"];
const IGNORED_FIELDS = new Set([
  "redirect",
  "_redirect",
  "_next",
  "redirect_url",
  "thank_you_url",
  "form_name",
  "_subject",
  "submit",
  ...HONEYPOT_FIELDS,
]);

export type ParsedInquiryInput = {
  name: string;
  email: string;
  phone: string | null;
  partnerName: string | null;
  eventType: string | null;
  eventDate: string | null;
  eventDateText: string | null;
  location: string | null;
  message: string | null;
  sourceAnswer: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  referrer: string | null;
  landingPage: string | null;
};

export type ParseInquiryResult =
  | { ok: true; data: ParsedInquiryInput; isSpam: boolean }
  | { ok: false; error: "invalid_email" | "missing_name" };

function normKey(key: string): string {
  return key.trim().toLowerCase().replace(/[\s.-]+/g, "_");
}

function clip(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Parse a requested date (2027-06-12, 6/12/2027, June 12 2027) into YYYY-MM-DD. */
export function parseInquiryDate(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const key = `${iso[1]}-${iso[2]!.padStart(2, "0")}-${iso[3]!.padStart(2, "0")}`;
    return parseDateKey(key) ? key : null;
  }
  const us = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (us) {
    const year = us[3]!.length === 2 ? `20${us[3]}` : us[3]!;
    const key = `${year}-${us[1]!.padStart(2, "0")}-${us[2]!.padStart(2, "0")}`;
    return parseDateKey(key) ? key : null;
  }
  const withoutYear = value.replace(/\b\d{4}\b/, "");
  const dayMatch = withoutYear.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/i);
  if (!/\b\d{4}\b/.test(value) || !dayMatch) {
    return null;
  }
  const expectedDay = Number(dayMatch[1]);
  const parsed = new Date(`${value.replace(/(\d)(st|nd|rd|th)\b/gi, "$1")} 12:00 UTC`);
  if (Number.isNaN(parsed.getTime())) return null;
  // Guard against JS Date rollover (e.g. "June 31, 2027" -> July 1, "Feb 30, 2027" -> Mar 2).
  if (parsed.getUTCDate() !== expectedDay) return null;
  return parsed.toISOString().slice(0, 10);
}

export function parseInquiryPayload(raw: Record<string, string>): ParseInquiryResult {
  const fields = new Map<string, string>();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") continue;
    fields.set(normKey(key), value);
  }

  const used = new Set<string>();
  const pick = (aliases: readonly string[]): string | null => {
    for (const alias of aliases) {
      const value = fields.get(alias);
      if (value != null && value.trim()) {
        used.add(alias);
        return value.trim();
      }
    }
    return null;
  };

  const isSpam = HONEYPOT_FIELDS.some((f) => Boolean(fields.get(f)?.trim()));

  const email = clip(pick(FIELD_ALIASES.email), 254)?.toLowerCase() ?? "";
  if (!EMAIL_RE.test(email)) return { ok: false, error: "invalid_email" };

  const first = pick(FIELD_ALIASES.firstName);
  const last = pick(FIELD_ALIASES.lastName);
  const name =
    clip(pick(FIELD_ALIASES.name), 120) ??
    clip([first, last].filter(Boolean).join(" "), 120) ??
    null;
  if (!name) return { ok: false, error: "missing_name" };

  const eventDateText = clip(pick(FIELD_ALIASES.eventDate), 120);
  const baseMessage = clip(pick(FIELD_ALIASES.message), 5_000);

  const parsed: ParsedInquiryInput = {
    name,
    email,
    phone: clip(pick(FIELD_ALIASES.phone), 40),
    partnerName: clip(pick(FIELD_ALIASES.partnerName), 120),
    eventType: clip(pick(FIELD_ALIASES.eventType), 80),
    eventDate: parseInquiryDate(eventDateText),
    eventDateText,
    location: clip(pick(FIELD_ALIASES.location), 200),
    message: baseMessage,
    sourceAnswer: clip(pick(FIELD_ALIASES.source), 200),
    utmSource: clip(pick(FIELD_ALIASES.utmSource), 120),
    utmMedium: clip(pick(FIELD_ALIASES.utmMedium), 120),
    utmCampaign: clip(pick(FIELD_ALIASES.utmCampaign), 200),
    referrer: clip(pick(FIELD_ALIASES.referrer), 500),
    landingPage: clip(pick(FIELD_ALIASES.landingPage), 500),
  };

  // Keep answers to any custom questions (budget, guest count…) rather than dropping them.
  const extras: string[] = [];
  for (const [key, value] of fields) {
    if (used.has(key) || IGNORED_FIELDS.has(key) || key.startsWith("_") || !value.trim()) continue;
    const label = key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
    extras.push(`${label}: ${value.trim().slice(0, 500)}`);
    if (extras.length >= 20) break;
  }
  if (extras.length) {
    parsed.message = clip([baseMessage, extras.join("\n")].filter(Boolean).join("\n\n"), 8_000);
  }

  return { ok: true, data: parsed, isSpam };
}

// --- Availability ----------------------------------------------------------------

export function formatInquiryDate(dateKey: string | null | undefined): string | null {
  const parsed = dateKey ? parseDateKey(dateKey) : null;
  if (!parsed) return null;
  return new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day, 12)).toLocaleDateString(
    "en-US",
    { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" },
  );
}

/** Check a requested event date against booked jobs, open proposals, sessions, and synced calendars. */
export async function checkInquiryDate(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  dateKey: string | null;
}): Promise<InquiryDateCheck> {
  const { db, env, workspace, dateKey } = opts;
  const checkedAt = new Date().toISOString();
  const parsed = dateKey ? parseDateKey(dateKey) : null;
  if (!parsed) return { status: "unknown", details: [], checkedAt };

  const timeZone = workspace.timezone || "America/Denver";
  const nextDateKey = addDaysToDateKey(dateKey!, 1);
  const nextParsed = parseDateKey(nextDateKey)!;
  const dayStart = zonedWallTimeToUtc(parsed.year, parsed.month, parsed.day, 0, 0, timeZone);
  const dayEnd = zonedWallTimeToUtc(
    nextParsed.year,
    nextParsed.month,
    nextParsed.day,
    0,
    0,
    timeZone,
  );

  const [dayJobs, dayBookings, external] = await Promise.all([
    db.query.jobs.findMany({
      where: and(
        eq(jobs.workspaceId, workspace.id),
        gte(jobs.eventDate, new Date(dayStart.getTime() - 86_400_000)),
        lt(jobs.eventDate, new Date(dayEnd.getTime() + 86_400_000)),
        ne(jobs.status, "cancelled"),
      ),
      columns: { id: true, title: true, status: true, eventDate: true },
    }),
    db.query.bookings.findMany({
      where: and(
        eq(bookings.workspaceId, workspace.id),
        eq(bookings.status, "confirmed"),
        lt(bookings.startsAt, dayEnd),
        gt(bookings.endsAt, dayStart),
      ),
      with: { bookingType: true },
    }),
    getExternalBusyIntervals(workspace, env, dayStart, dayEnd).catch(() => ({
      intervals: [],
      warnings: ["Could not check synced calendars."],
    })),
  ]);

  const sameDayJobs = dayJobs.filter(
    (j) => utcToZonedParts(j.eventDate, timeZone).dateKey === dateKey,
  );
  const bookedJobs = sameDayJobs.filter((j) =>
    ["booked", "completed", "contract_signed"].includes(j.status),
  );
  const pendingJobs = sameDayJobs.filter((j) => j.status === "lead" || j.status === "proposal");
  const sessions = dayBookings.filter((b) => b.bookingType?.kind !== "call");
  const bigBlocks = external.intervals.filter(
    (b) => b.allDay || b.end.getTime() - b.start.getTime() >= 4 * 3_600_000,
  );
  const smallBlocks = external.intervals.length - bigBlocks.length;

  const details: string[] = [];
  for (const j of bookedJobs) details.push(`Booked: ${j.title}`);
  for (const s of sessions) {
    details.push(
      `Session: ${s.bookingType?.name ?? "Booking"} at ${formatTimeInTz(s.startsAt, timeZone)} (${s.clientName})`,
    );
  }
  for (const b of bigBlocks) details.push(`Calendar: ${b.allDay ? "all-day event" : "long event"} (${b.source})`);
  for (const j of pendingJobs) details.push(`Open proposal: ${j.title}`);
  if (smallBlocks > 0) {
    details.push(`${smallBlocks} shorter calendar event${smallBlocks === 1 ? "" : "s"} that day`);
  }
  details.push(...external.warnings);

  let status: InquiryDateCheck["status"] = "available";
  if (bookedJobs.length) status = "booked";
  else if (sessions.length || bigBlocks.length) status = "conflict";
  else if (pendingJobs.length) status = "tentative";

  return { status, details, checkedAt };
}

export type CallSlotCandidate = {
  value: string;
  startsAt: string;
  endsAt: string;
  dateKey: string;
  label: string;
};

function shortTimeZoneName(date: Date, timeZone: string): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
      .formatToParts(date)
      .find((p) => p.type === "timeZoneName");
    return part?.value ?? "";
  } catch {
    return "";
  }
}

export function formatSlotLabel(slot: { startsAt: string; endsAt: string }, timeZone: string): string {
  const start = new Date(slot.startsAt);
  const end = new Date(slot.endsAt);
  const tz = shortTimeZoneName(start, timeZone);
  return `${formatDateHeadingInTz(start, timeZone)} · ${formatTimeInTz(start, timeZone)} – ${formatTimeInTz(end, timeZone)}${tz ? ` ${tz}` : ""}`;
}

/**
 * Open call slots for the next two weeks plus a suggested spread of up to 3 —
 * one per day, alternating early / late / middle so the client gets real choice.
 */
export async function suggestCallSlots(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  count?: number;
}): Promise<{ candidates: CallSlotCandidate[]; suggested: CallSlotOffer[] }> {
  const { db, env, workspace } = opts;
  const count = Math.min(3, Math.max(1, opts.count ?? 3));
  const callType = await getPrimaryCallBookingType(db, workspace.id);
  if (!callType) return { candidates: [], suggested: [] };

  const timeZone = workspace.timezone || "America/Denver";
  const avail = await computeAvailability({ db, env, workspace, bookingType: callType, days: 14 });
  const openDays = avail.days.filter((d) => d.mode === "open" && d.slots.length > 0);

  const candidates: CallSlotCandidate[] = openDays.flatMap((d) =>
    d.slots.map((s) => ({
      value: `${s.startsAtIso}|${s.endsAtIso}`,
      startsAt: s.startsAtIso,
      endsAt: s.endsAtIso,
      dateKey: d.dateKey,
      label: formatSlotLabel({ startsAt: s.startsAtIso, endsAt: s.endsAtIso }, timeZone),
    })),
  );

  const suggested: CallSlotOffer[] = [];
  openDays.slice(0, count).forEach((day, i) => {
    const slots = day.slots;
    const index = i % 3 === 0 ? 0 : i % 3 === 1 ? slots.length - 1 : Math.floor(slots.length / 2);
    const slot = slots[index]!;
    suggested.push({ id: createId().slice(0, 10), startsAt: slot.startsAtIso, endsAt: slot.endsAtIso });
  });

  // Fewer open days than requested: fill from remaining slots on the same days.
  if (suggested.length < count) {
    const taken = new Set(suggested.map((s) => s.startsAt));
    for (const c of candidates) {
      if (suggested.length >= count) break;
      if (taken.has(c.startsAt)) continue;
      suggested.push({ id: createId().slice(0, 10), startsAt: c.startsAt, endsAt: c.endsAt });
      taken.add(c.startsAt);
    }
  }

  suggested.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return { candidates, suggested };
}

/** Parse "<startIso>|<endIso>" form values into 1–3 future, de-duplicated offers. */
export function parseSlotSelections(values: string[]): CallSlotOffer[] {
  const offers: CallSlotOffer[] = [];
  const seen = new Set<string>();
  for (const entry of values) {
    const [startIso, endIso] = entry.split("|");
    if (!startIso || !endIso) continue;
    const start = new Date(startIso);
    const end = new Date(endIso);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) continue;
    if (start.getTime() < Date.now() - 60_000) continue;
    if (seen.has(start.toISOString())) continue;
    seen.add(start.toISOString());
    offers.push({ id: createId().slice(0, 10), startsAt: start.toISOString(), endsAt: end.toISOString() });
    if (offers.length >= 3) break;
  }
  return offers.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

// --- Drafting ----------------------------------------------------------------------

export const CALL_TIMES_TOKEN = "{{callTimes}}";
export const CALL_LINK_TOKEN = "{{callLink}}";

function availabilityNote(check: InquiryDateCheck, dateLabel: string | null): string {
  if (!dateLabel) return "";
  switch (check.status) {
    case "available":
    case "tentative":
      return `Great news — ${dateLabel} is currently open on my calendar!`;
    case "booked":
      return `Unfortunately I'm already booked on ${dateLabel}, but I'd still love to chat — I'm happy to talk through options and share a few photographers I trust.`;
    default:
      return "";
  }
}

export function pickInquiryTemplates(
  templates: MessageTemplate[],
  emailTemplateId?: string | null,
): { email: MessageTemplate | null; sms: MessageTemplate | null; emailOptions: MessageTemplate[] } {
  const inquiryTemplates = templates.filter((t) => t.trigger === "inquiry_reply" && t.enabled);
  const emailOptions = inquiryTemplates.filter((t) => t.channel === "email");
  const email =
    (emailTemplateId && emailOptions.find((t) => t.id === emailTemplateId)) ||
    emailOptions.find((t) => t.systemKey === "inquiry_reply:email") ||
    emailOptions[0] ||
    null;
  const smsOptions = inquiryTemplates.filter((t) => t.channel === "sms");
  const sms = smsOptions.find((t) => t.systemKey === "inquiry_reply:sms") || smsOptions[0] || null;
  return { email, sms, emailOptions };
}

const FALLBACK_SUBJECT = "Thanks for reaching out, {{clientFirstName}}!";
const FALLBACK_BODY =
  "Hi {{clientFirstName}},\n\nThank you so much for reaching out! {{availabilityNote}}\n\nI'd love to hop on a quick call. Here are a few times I'm free:\n\n{{callTimes}}\n\nTalk soon,\n{{photographerName}}";

function tidyDraft(text: string): string {
  return text
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function buildInquiryDraft(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  inquiry: Pick<Inquiry, "name" | "eventDate" | "eventDateText" | "eventType">;
  emailTemplateId?: string | null;
}): Promise<{
  templateId: string | null;
  subject: string;
  body: string;
  smsBody: string | null;
  slots: CallSlotOffer[];
  dateCheck: InquiryDateCheck;
}> {
  const { db, env, workspace, inquiry } = opts;
  const [templates, dateCheck, slotInfo] = await Promise.all([
    listWorkspaceTemplates(db, workspace.id),
    checkInquiryDate({ db, env, workspace, dateKey: inquiry.eventDate }),
    suggestCallSlots({ db, env, workspace }),
  ]);
  const { email, sms } = pickInquiryTemplates(templates, opts.emailTemplateId);

  const dateLabel = formatInquiryDate(inquiry.eventDate);
  const firstName = inquiry.name.trim().split(/\s+/)[0] || inquiry.name;
  const vars: Record<string, string> = {
    ...buildStudioMergeVars(workspace),
    studioName: resolveStudioName(workspace),
    clientName: inquiry.name,
    clientFirstName: firstName,
    eventDate: dateLabel ?? inquiry.eventDateText ?? "your date",
    eventType: inquiry.eventType?.toLowerCase() ?? "",
    availabilityNote: availabilityNote(dateCheck, dateLabel),
    // Filled in at send time, once the final call times are chosen.
    callTimes: CALL_TIMES_TOKEN,
    callLink: CALL_LINK_TOKEN,
  };

  return {
    templateId: email?.id ?? null,
    subject: renderEmailSubject(email?.subject || FALLBACK_SUBJECT, vars),
    body: tidyDraft(renderMessageText(email?.body || FALLBACK_BODY, vars)),
    smsBody: sms ? tidyDraft(renderMessageText(sms.body, vars)) : null,
    slots: slotInfo.suggested,
    dateCheck,
  };
}

// --- Rendering the final reply ------------------------------------------------------

export function renderInquiryEmailHtml(opts: {
  workspace: WorkspaceRow;
  body: string;
  slots: CallSlotOffer[];
  inviteUrl: string;
  fullBookingUrl: string | null;
}): string {
  const { workspace, slots, inviteUrl } = opts;
  const brand = resolveBrand(workspace);
  const timeZone = workspace.timezone || "America/Denver";

  const buttons = slots
    .map((slot) => {
      const href = `${inviteUrl}?slot=${encodeURIComponent(slot.id)}`;
      return `<p style="margin:0 0 10px;"><a href="${escapeHtml(href)}" style="display:block;text-align:center;background:${brand.accentColor};color:#ffffff;text-decoration:none;padding:12px 16px;border-radius:8px;font-weight:600;">${escapeHtml(formatSlotLabel(slot, timeZone))}</a></p>`;
    })
    .join("\n");
  const buttonsBlock = `<div style="margin:18px 0;">${buttons}</div>`;
  const inlineTimes = slots.map((s) => formatSlotLabel(s, timeZone)).join(", ");

  let placedButtons = false;
  const paragraphs = opts.body
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      if (block === CALL_TIMES_TOKEN) {
        placedButtons = true;
        return buttonsBlock;
      }
      const html = escapeHtml(block)
        .replaceAll(escapeHtml(CALL_TIMES_TOKEN), escapeHtml(inlineTimes))
        .replaceAll(
          escapeHtml(CALL_LINK_TOKEN),
          `<a href="${escapeHtml(inviteUrl)}" style="color:${brand.accentColor};font-weight:600;">${escapeHtml(inviteUrl)}</a>`,
        )
        .replace(/\r?\n/g, "<br />");
      return `<p style="margin:0 0 12px;">${html}</p>`;
    });

  if (!placedButtons && slots.length) {
    paragraphs.push(buttonsBlock);
  }
  if (opts.fullBookingUrl) {
    paragraphs.push(
      `<p style="margin:14px 0 0;font-size:13px;color:#57534e;">None of those times work? <a href="${escapeHtml(opts.fullBookingUrl)}" style="color:${brand.accentColor};">See all my open times</a>.</p>`,
    );
  }

  return wrapBrandedEmailHtml({
    brand,
    studioName: resolveStudioName(workspace),
    studioInfo: workspace,
    bodyHtml: paragraphs.join("\n"),
  });
}

export function renderInquirySms(
  body: string,
  slots: CallSlotOffer[],
  inviteUrl: string,
  timeZone: string,
): string {
  return body
    .replaceAll(CALL_LINK_TOKEN, inviteUrl)
    .replaceAll(CALL_TIMES_TOKEN, slots.map((s) => formatSlotLabel(s, timeZone)).join("; "))
    .trim();
}

/** `sms:` deep link so the studio can send from their own phone when Twilio isn't set up. */
export function smsDeepLink(phone: string | null | undefined, body: string): string | null {
  const to = normalizePhone(phone);
  if (!to) return null;
  return `sms:${to}?&body=${encodeURIComponent(body)}`;
}

// --- Creating inquiries --------------------------------------------------------------

async function findOrCreateClient(
  db: Db,
  workspaceId: string,
  input: { name: string; email: string; phone: string | null; partnerName: string | null },
): Promise<string> {
  const existing = await db.query.clients.findFirst({
    where: and(
      eq(clients.workspaceId, workspaceId),
      sql`lower(${clients.email}) = ${input.email.toLowerCase()}`,
    ),
  });
  if (existing) {
    if ((!existing.phone && input.phone) || (!existing.secondaryName && input.partnerName)) {
      await db
        .update(clients)
        .set({
          phone: existing.phone ?? input.phone,
          secondaryName: existing.secondaryName ?? input.partnerName,
          updatedAt: new Date(),
        })
        .where(eq(clients.id, existing.id));
    }
    return existing.id;
  }

  const id = createId();
  await db.insert(clients).values({
    id,
    workspaceId,
    name: input.name,
    email: input.email,
    phone: input.phone,
    secondaryName: input.partnerName,
  });
  return id;
}

export async function createInquiry(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  input: ParsedInquiryInput;
  intakeMethod: "website_form" | "manual";
  /** Manual entries pick their source directly */
  source?: InquirySourceKey;
  sourceDetail?: string | null;
}): Promise<Inquiry> {
  const { db, env, workspace, input } = opts;
  const detected = opts.source
    ? { source: opts.source, detail: opts.sourceDetail ?? input.sourceAnswer }
    : detectInquirySource({
        explicit: input.sourceAnswer,
        utmSource: input.utmSource,
        referrer: input.referrer,
        fallback: opts.intakeMethod === "website_form" ? "website" : "other",
      });
  const sourceDetail =
    [detected.detail, input.utmCampaign ? `campaign: ${input.utmCampaign}` : null]
      .filter(Boolean)
      .join(" · ") || null;

  const clientId = await findOrCreateClient(db, workspace.id, input);
  const id = createId();
  const [created] = await db
    .insert(inquiries)
    .values({
      id,
      workspaceId: workspace.id,
      clientId,
      source: detected.source,
      sourceDetail: sourceDetail?.slice(0, 500) ?? null,
      intakeMethod: opts.intakeMethod,
      name: input.name,
      email: input.email,
      phone: input.phone,
      eventType: input.eventType,
      eventDate: input.eventDate,
      eventDateText: input.eventDateText,
      location: input.location,
      message: input.message,
      utmSource: input.utmSource,
      utmMedium: input.utmMedium,
      utmCampaign: input.utmCampaign,
      referrer: input.referrer,
      landingPage: input.landingPage,
    })
    .returning();

  try {
    const draft = await buildInquiryDraft({ db, env, workspace, inquiry: created! });
    const [updated] = await db
      .update(inquiries)
      .set({
        dateCheck: draft.dateCheck,
        draftTemplateId: draft.templateId,
        draftSubject: draft.subject,
        draftBody: draft.body,
        draftSmsBody: draft.smsBody,
        draftSlots: draft.slots,
        updatedAt: new Date(),
      })
      .where(eq(inquiries.id, id))
      .returning();
    return updated ?? created!;
  } catch (err) {
    // The inquiry itself is saved; the draft can be regenerated from the review screen.
    console.error("Failed to prepare inquiry draft", err);
    return created!;
  }
}

export async function notifyStudioOfInquiry(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  inquiry: Inquiry;
}): Promise<void> {
  const { db, env, workspace, inquiry } = opts;
  if (!workspace.contactEmail) return;
  const brand = resolveBrand(workspace);
  const reviewUrl = new URL(`/app/inquiries/${encodeURIComponent(inquiry.id)}`, env.APP_URL).toString();
  const dateLabel = formatInquiryDate(inquiry.eventDate) ?? inquiry.eventDateText;
  const check = inquiry.dateCheck ? DATE_CHECK_META[inquiry.dateCheck.status] : null;
  const rows = [
    inquiry.eventType ? `Type: ${inquiry.eventType}` : null,
    dateLabel ? `Date: ${dateLabel}${check && inquiry.eventDate ? ` — ${check.label}` : ""}` : null,
    inquiry.location ? `Location: ${inquiry.location}` : null,
    `Source: ${inquirySourceLabel(inquiry.source)}${inquiry.sourceDetail ? ` (${inquiry.sourceDetail})` : ""}`,
    inquiry.phone ? `Phone: ${inquiry.phone}` : null,
  ].filter(Boolean) as string[];

  const bodyHtml = `<p style="margin:0 0 12px;"><strong>${escapeHtml(inquiry.name)}</strong> (${escapeHtml(inquiry.email)}) just sent an inquiry.</p>
<div style="margin:14px 0;padding:14px 16px;border-radius:10px;border:1px solid #e7e5e4;background:#ffffff;font-size:14px;">
${rows.map((r) => `<p style="margin:0 0 4px;">${escapeHtml(r)}</p>`).join("\n")}
${inquiry.message ? `<p style="margin:10px 0 0;color:#57534e;">${escapeHtml(inquiry.message.slice(0, 1200)).replace(/\r?\n/g, "<br />")}</p>` : ""}
</div>
<p style="margin:0;">Your reply is drafted with ${inquiry.draftSlots?.length ?? 0} open call time${inquiry.draftSlots?.length === 1 ? "" : "s"} — review it and hit send.</p>
${brandedPortalLink(reviewUrl, "Review & send reply", brand.accentColor)}`;

  try {
    await sendEmail(db, env, {
      workspaceId: workspace.id,
      kind: "inquiry_notification",
      to: workspace.contactEmail,
      replyTo: inquiry.email,
      subject: `New inquiry: ${inquiry.name}${dateLabel ? ` — ${dateLabel}` : ""}`,
      html: wrapBrandedEmailHtml({ brand, studioName: resolveStudioName(workspace), bodyHtml }),
    });
  } catch (err) {
    console.error("Failed to notify studio of new inquiry", err);
  }
}

// --- Sending the reviewed reply ----------------------------------------------------

export type SmsTiming = "now" | "next_day" | "none";

export type SendInquiryReplyResult = {
  emailSent: boolean;
  sms: "sent" | "queued" | "manual" | "skipped" | "failed";
};

export async function sendInquiryReply(opts: {
  db: Db;
  env: AppEnv;
  workspace: WorkspaceRow;
  inquiry: Inquiry;
  subject: string;
  body: string;
  smsBody: string | null;
  slots: CallSlotOffer[];
  smsTiming: SmsTiming;
}): Promise<SendInquiryReplyResult> {
  const { db, env, workspace, inquiry, slots } = opts;
  const timeZone = workspace.timezone || "America/Denver";
  const callType = await getPrimaryCallBookingType(db, workspace.id);

  const token = createClientToken();
  const inviteUrl = new URL(`/book/invite/${encodeURIComponent(token)}`, env.APP_URL).toString();
  const fullBookingUrl = callType
    ? new URL(
        `/book/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(callType.slug)}`,
        env.APP_URL,
      ).toString()
    : null;
  const latestEnd = new Date(slots[slots.length - 1]!.endsAt);

  const inviteId = createId();
  await db.insert(callSlotInvites).values({
    id: inviteId,
    workspaceId: workspace.id,
    jobId: inquiry.jobId,
    inquiryId: inquiry.id,
    bookingTypeId: callType?.id ?? null,
    token,
    title: `${callType?.name ?? "Intro call"} — ${inquiry.name}`,
    message: null,
    slots,
    expiresAt: new Date(latestEnd.getTime() + 24 * 3_600_000),
  });

  const html = renderInquiryEmailHtml({ workspace, body: opts.body, slots, inviteUrl, fullBookingUrl });
  let emailResult;
  try {
    emailResult = await sendEmail(db, env, {
      workspaceId: workspace.id,
      jobId: inquiry.jobId ?? undefined,
      kind: "inquiry_reply",
      to: inquiry.email,
      replyTo: workspace.contactEmail,
      subject: opts.subject,
      html,
    });
  } catch (err) {
    // Clean up orphaned invite if Resend fails so the DB doesn't accumulate dead invites.
    await db.delete(callSlotInvites).where(eq(callSlotInvites.id, inviteId)).catch(() => {});
    throw err;
  }

  if (inquiry.jobId) {
    await recordProposalEvent(db, {
      workspaceId: workspace.id,
      jobId: inquiry.jobId,
      type: "call_invite_sent",
      metadata: { inquiryId: inquiry.id, slotCount: slots.length },
    });
  }

  const now = new Date();
  const wantsSms = opts.smsTiming !== "none";
  const finalSms =
    wantsSms && opts.smsBody?.trim()
      ? renderInquirySms(opts.smsBody, slots, inviteUrl, timeZone)
      : null;
  let sms: SendInquiryReplyResult["sms"] = "skipped";
  let smsFollowUpDueAt: Date | null = null;
  let smsFollowUpSentAt: Date | null = inquiry.smsFollowUpSentAt ?? null;

  if (finalSms && normalizePhone(inquiry.phone)) {
    if (!isTwilioConfigured(env)) {
      sms = "manual";
    } else if (opts.smsTiming === "next_day") {
      // Daily cron picks this up on its next run after the due time.
      smsFollowUpDueAt = new Date(now.getTime() + 20 * 3_600_000);
      sms = "queued";
    } else {
      try {
        const result = await sendSms(db, env, {
          workspaceId: workspace.id,
          jobId: inquiry.jobId ?? undefined,
          kind: "inquiry_follow_up",
          to: inquiry.phone!,
          body: finalSms,
        });
        if (result.sent) {
          sms = "sent";
          smsFollowUpSentAt = now;
        } else {
          sms = "manual";
        }
      } catch (err) {
        console.error("Inquiry follow-up SMS failed", err);
        sms = "failed";
      }
    }
  }

  await db
    .update(inquiries)
    .set({
      status: inquiry.status === "new" ? "replied" : inquiry.status,
      repliedAt: inquiry.repliedAt ?? now,
      draftSubject: opts.subject,
      draftBody: opts.body,
      draftSmsBody: opts.smsBody,
      draftSlots: slots,
      smsBody: finalSms ?? (inquiry.smsFollowUpSentAt ? inquiry.smsBody : null),
      smsFollowUpDueAt,
      smsFollowUpSentAt,
      updatedAt: now,
    })
    .where(eq(inquiries.id, inquiry.id));

  return { emailSent: emailResult.sent, sms };
}

// --- Lifecycle hooks ------------------------------------------------------------------

export async function markInquiryCallBooked(db: Db, inquiryId: string): Promise<void> {
  const now = new Date();
  await db
    .update(inquiries)
    .set({ status: "call_booked", callBookedAt: now, smsFollowUpDueAt: null, updatedAt: now })
    .where(and(eq(inquiries.id, inquiryId), inArray(inquiries.status, ["new", "replied"])));
}

/** A booked job (retainer / booking payment) converts every inquiry linked to it. */
export async function markInquiriesBookedForJob(db: Db, jobId: string): Promise<void> {
  const now = new Date();
  await db
    .update(inquiries)
    .set({ status: "booked", bookedAt: now, smsFollowUpDueAt: null, updatedAt: now })
    .where(and(eq(inquiries.jobId, jobId), notInArray(inquiries.status, ["booked", "spam"])));
}

/** Daily cron: send "next day" follow-up texts to inquiries that still haven't booked a call. */
export async function runInquiryFollowUps(db: Db, env: AppEnv): Promise<{ inquiryTexts: number }> {
  const now = new Date();
  const due = await db.query.inquiries.findMany({
    where: and(
      isNotNull(inquiries.smsFollowUpDueAt),
      lte(inquiries.smsFollowUpDueAt, now),
      isNull(inquiries.smsFollowUpSentAt),
    ),
    limit: 200,
  });

  let inquiryTexts = 0;
  const clearIds: string[] = [];
  const twilioReady = isTwilioConfigured(env);

  for (const inquiry of due) {
    if (inquiry.status !== "replied" || !inquiry.smsBody || !inquiry.phone) {
      clearIds.push(inquiry.id);
      continue;
    }
    if (!twilioReady) continue;
    try {
      const result = await sendSms(db, env, {
        workspaceId: inquiry.workspaceId,
        jobId: inquiry.jobId ?? undefined,
        kind: "inquiry_follow_up",
        to: inquiry.phone,
        body: inquiry.smsBody,
      });
      if (result.sent) inquiryTexts += 1;
      await db
        .update(inquiries)
        .set({
          smsFollowUpSentAt: result.sent ? now : null,
          smsFollowUpDueAt: null,
          updatedAt: now,
        })
        .where(eq(inquiries.id, inquiry.id));
    } catch (err) {
      console.error("Scheduled inquiry SMS failed", { inquiryId: inquiry.id, err });
      // Clear due timestamp so permanent failures (landline/opt-out) don't retry infinitely;
      // the studio can still send manually from the inquiry page.
      clearIds.push(inquiry.id);
    }
  }

  if (clearIds.length > 0) {
    await db
      .update(inquiries)
      .set({ smsFollowUpDueAt: null, updatedAt: now })
      .where(inArray(inquiries.id, clearIds));
  }
  return { inquiryTexts };
}
