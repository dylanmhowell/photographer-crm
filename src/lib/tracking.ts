import type { APIContext, AstroGlobal } from "astro";
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db";
import { jobs, proposalEvents, type ProposalEventType } from "../db/schema";
import { getNeonSessionUser, hasAuthSessionCookie } from "./auth";
import type { AppEnv } from "./env";
import { createId } from "./id";
import { formatCents } from "./money";

type AstroLike = Pick<APIContext, "request" | "cookies" | "url"> | AstroGlobal;

const VIEW_DEDUPE_WINDOW_MS = 60_000;
const INTERACTION_DEDUPE_WINDOW_MS = 5 * 60_000;

const BOT_USER_AGENT_RE =
  /\b(bot|crawler|spider|slurp|preview|facebookexternalhit|facebot|slackbot|whatsapp|telegrambot|discordbot|twitterbot|linkedinbot|pinterest|applebot|googlebot|bingbot|duckduckbot|yandex|baiduspider|semrush|ahrefs|mj12bot|curl|wget|python-requests|go-http-client|headlesschrome|phantomjs|lighthouse)\b/i;

export function isLikelyBotUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  return BOT_USER_AGENT_RE.test(userAgent);
}

export function sanitizeUserAgent(request: Request): string | null {
  return request.headers.get("user-agent")?.trim().slice(0, 512) || null;
}

/**
 * Check whether the incoming request belongs to the workspace owner so the
 * photographer's own previews do not pollute client engagement metrics.
 */
export async function isWorkspaceOwnerRequest(
  ctx: AstroLike,
  env: AppEnv,
  ownerUserId: string,
): Promise<boolean> {
  if (!hasAuthSessionCookie(ctx.request.headers.get("cookie"))) return false;
  try {
    const user = await getNeonSessionUser(ctx, env);
    return Boolean(user && user.id === ownerUserId);
  } catch {
    return false;
  }
}

export async function recordProposalEvent(
  db: Db,
  input: {
    workspaceId: string;
    jobId: string;
    type: ProposalEventType;
    emailLogId?: string | null;
    providerEventId?: string | null;
    metadata?: Record<string, unknown> | null;
    ip?: string | null;
    userAgent?: string | null;
    createdAt?: Date;
  },
): Promise<{ recorded: boolean }> {
  const values = {
    id: createId(),
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    emailLogId: input.emailLogId ?? null,
    type: input.type,
    providerEventId: input.providerEventId ?? null,
    metadata: input.metadata ?? null,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
  };

  if (input.providerEventId) {
    const inserted = await db
      .insert(proposalEvents)
      .values(values)
      .onConflictDoNothing({ target: proposalEvents.providerEventId })
      .returning({ id: proposalEvents.id });
    return { recorded: inserted.length > 0 };
  }

  await db.insert(proposalEvents).values(values);
  return { recorded: true };
}

async function hasRecentEvent(
  db: Db,
  params: {
    jobId: string;
    type: ProposalEventType;
    ip: string | null;
    windowMs: number;
    now: Date;
  },
): Promise<boolean> {
  const cutoff = new Date(params.now.getTime() - params.windowMs);
  const conditions = [
    eq(proposalEvents.jobId, params.jobId),
    eq(proposalEvents.type, params.type),
    gte(proposalEvents.createdAt, cutoff),
  ];
  if (params.ip && params.ip !== "unknown") {
    conditions.push(eq(proposalEvents.ip, params.ip));
  }

  const recent = await db.query.proposalEvents.findFirst({
    where: and(...conditions),
    columns: { id: true },
  });
  return Boolean(recent);
}

export async function recordProposalView(
  db: Db,
  input: {
    workspaceId: string;
    jobId: string;
    ip: string | null;
    userAgent: string | null;
    now?: Date;
  },
): Promise<{ recorded: boolean }> {
  const now = input.now ?? new Date();
  const recent = await hasRecentEvent(db, {
    jobId: input.jobId,
    type: "proposal_viewed",
    ip: input.ip,
    windowMs: VIEW_DEDUPE_WINDOW_MS,
    now,
  });
  if (recent) return { recorded: false };

  await recordProposalEvent(db, {
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    type: "proposal_viewed",
    ip: input.ip,
    userAgent: input.userAgent,
    createdAt: now,
  });

  await db
    .update(jobs)
    .set({
      proposalFirstViewedAt: sql`COALESCE(${jobs.proposalFirstViewedAt}, ${now})`,
      proposalLastViewedAt: now,
      proposalViewCount: sql`${jobs.proposalViewCount} + 1`,
    })
    .where(eq(jobs.id, input.jobId));

  return { recorded: true };
}

export type ClientBeaconEventType =
  | "proposal_viewed"
  | "contract_viewed"
  | "sign_fallback_opened";

export async function recordPortalInteraction(
  db: Db,
  input: {
    workspaceId: string;
    jobId: string;
    type: Exclude<ClientBeaconEventType, "proposal_viewed">;
    ip: string | null;
    userAgent: string | null;
    now?: Date;
  },
): Promise<{ recorded: boolean }> {
  const now = input.now ?? new Date();
  const recent = await hasRecentEvent(db, {
    jobId: input.jobId,
    type: input.type,
    ip: input.ip,
    windowMs: INTERACTION_DEDUPE_WINDOW_MS,
    now,
  });
  if (recent) return { recorded: false };

  return recordProposalEvent(db, {
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    type: input.type,
    ip: input.ip,
    userAgent: input.userAgent,
    createdAt: now,
  });
}

export type DescribedProposalEvent = {
  label: string;
  detail?: string;
  tone: "neutral" | "accent" | "success" | "warn";
};

function readString(
  meta: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  const value = meta?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readNumber(
  meta: Record<string, unknown> | null | undefined,
  key: string,
): number | undefined {
  const value = meta?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function describeProposalEvent(event: {
  type: ProposalEventType;
  metadata?: Record<string, unknown> | null;
}): DescribedProposalEvent {
  const meta = event.metadata;

  switch (event.type) {
    case "proposal_viewed":
      return { label: "Viewed proposal", tone: "accent" };
    case "contract_viewed":
      return { label: "Scrolled to contract", tone: "neutral" };
    case "sign_fallback_opened":
      return { label: "Opened typed-name signing option", tone: "neutral" };
    case "signwell_started":
      return { label: "Clicked Sign with SignWell", tone: "accent" };
    case "contract_signed": {
      const signer = readString(meta, "signer");
      const method = readString(meta, "method");
      const parts = [signer, method === "signwell" ? "via SignWell" : undefined].filter(
        Boolean,
      );
      return {
        label: "Signed contract",
        detail: parts.length ? parts.join(" · ") : undefined,
        tone: "success",
      };
    }
    case "paypal_started": {
      const kind = readString(meta, "paymentKind");
      const amountCents = readNumber(meta, "amountCents");
      const detail = [
        kind ? kind[0]!.toUpperCase() + kind.slice(1) : undefined,
        amountCents != null ? formatCents(amountCents) : undefined,
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        label: "Clicked Pay with PayPal",
        detail: detail || undefined,
        tone: "accent",
      };
    }
    case "payment_completed": {
      const kind = readString(meta, "paymentKind");
      const amountCents = readNumber(meta, "amountCents");
      const detail = [
        kind ? kind[0]!.toUpperCase() + kind.slice(1) : undefined,
        amountCents != null ? formatCents(amountCents) : undefined,
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        label: "Completed payment",
        detail: detail || undefined,
        tone: "success",
      };
    }
    case "questionnaire_submitted":
      return { label: "Submitted questionnaire", tone: "success" };
    case "email_sent": {
      const subject = readString(meta, "subject");
      const to = readString(meta, "to");
      return {
        label: "Email sent",
        detail: [subject, to].filter(Boolean).join(" → ") || undefined,
        tone: "neutral",
      };
    }
    case "email_delivered":
      return {
        label: "Email delivered",
        detail: readString(meta, "subject"),
        tone: "neutral",
      };
    case "email_opened":
      return {
        label: "Opened email",
        detail: readString(meta, "subject"),
        tone: "accent",
      };
    case "email_clicked": {
      const link = readString(meta, "link");
      return {
        label: "Clicked link in email",
        detail: link ?? readString(meta, "subject"),
        tone: "accent",
      };
    }
    case "email_bounced":
      return {
        label: "Email bounced",
        detail: readString(meta, "subject"),
        tone: "warn",
      };
    case "call_invite_sent": {
      const count = readNumber(meta, "slotCount");
      return {
        label: "Proposed call times sent",
        detail: count ? `${count} slot${count === 1 ? "" : "s"} offered` : undefined,
        tone: "neutral",
      };
    }
    case "call_booked":
      return {
        label: "Booked consultation call",
        detail: readString(meta, "when"),
        tone: "success",
      };
    case "session_booked":
      return {
        label: "Booked session",
        detail: readString(meta, "when"),
        tone: "success",
      };
  }
}

export function emailKindLabel(kind: string): string {
  switch (kind) {
    case "proposal":
      return "Proposal";
    case "questionnaire":
      return "Questionnaire";
    case "final_payment_reminder":
      return "Final payment reminder";
    case "payment_receipt":
      return "Payment receipt";
    case "call_invite":
      return "Call time proposal";
    case "booking_confirmation":
      return "Booking confirmation";
    case "booking_request":
      return "Booking request";
    case "inquiry_reply":
      return "Inquiry reply";
    case "sms:inquiry_follow_up":
      return "Inquiry follow-up text";
    default:
      return kind.replaceAll("_", " ");
  }
}

const studioDateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

export function formatStudioDateTime(date: Date, timeZone: string): string {
  let fmt = studioDateTimeFormatters.get(timeZone);
  if (!fmt) {
    if (studioDateTimeFormatters.size >= 32) studioDateTimeFormatters.clear();
    fmt = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    });
    studioDateTimeFormatters.set(timeZone, fmt);
  }
  return fmt.format(date);
}
