import type { ExternalIcalFeed } from "../db/schema";
import {
  decryptAppSecret,
  decryptScopedSecret,
  encryptAppSecret,
  encryptScopedSecret,
} from "./crypto";
import type { AppEnv } from "./env";
import { parseIcsBusyIntervals, type BusyInterval } from "./ical";
import {
  fetchPublicHttps,
  fetchWithTimeout,
  sanitizePublicHttpsUrl,
} from "./security";

const GOOGLE_TOKEN_SCOPE = "google-calendar-token";
const ICAL_FEED_SCOPE = "ical-feed-url";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "openid",
  "email",
].join(" ");

export type GoogleCalendarItem = {
  id: string;
  summary: string;
  primary: boolean;
  accessRole: string;
  backgroundColor?: string;
};

export function isGoogleCalendarOAuthConfigured(
  env: Pick<AppEnv, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">,
): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
}

export function googleOAuthRedirectUri(env: Pick<AppEnv, "APP_URL">): string {
  return new URL("/api/google/callback", env.APP_URL).toString();
}

export function buildGoogleOAuthUrl(
  env: Pick<AppEnv, "APP_URL" | "GOOGLE_CLIENT_ID">,
  state: string,
): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!.trim());
  url.searchParams.set("redirect_uri", googleOAuthRedirectUri(env));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

// --- AES-256-GCM encryption for refresh tokens & iCal URLs at rest ---

export async function encryptSecretToken(
  plaintext: string,
  secretOrEnv:
    | string
    | Pick<AppEnv, "NEON_AUTH_COOKIE_SECRET" | "TOKEN_ENCRYPTION_KEY">,
): Promise<string> {
  if (typeof secretOrEnv === "string") {
    return encryptScopedSecret(plaintext, secretOrEnv, GOOGLE_TOKEN_SCOPE);
  }
  return encryptAppSecret(plaintext, secretOrEnv, GOOGLE_TOKEN_SCOPE);
}

export async function decryptSecretToken(
  encoded: string,
  secretOrEnv:
    | string
    | Pick<AppEnv, "NEON_AUTH_COOKIE_SECRET" | "TOKEN_ENCRYPTION_KEY">,
): Promise<string | null> {
  if (typeof secretOrEnv === "string") {
    return decryptScopedSecret(encoded, secretOrEnv, GOOGLE_TOKEN_SCOPE);
  }
  return decryptAppSecret(encoded, secretOrEnv, GOOGLE_TOKEN_SCOPE);
}

export async function encryptIcalFeedUrl(
  url: string,
  env: Pick<AppEnv, "NEON_AUTH_COOKIE_SECRET" | "TOKEN_ENCRYPTION_KEY">,
): Promise<string> {
  return encryptAppSecret(url, env, ICAL_FEED_SCOPE);
}

export async function resolveIcalFeedUrl(
  feed: ExternalIcalFeed,
  env: Pick<AppEnv, "NEON_AUTH_COOKIE_SECRET" | "TOKEN_ENCRYPTION_KEY">,
): Promise<string | null> {
  if (feed.urlEnc) {
    return decryptAppSecret(feed.urlEnc, env, ICAL_FEED_SCOPE);
  }
  return feed.url ?? null;
}

export async function exchangeGoogleCodeForTokens(
  env: Pick<AppEnv, "APP_URL" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">,
  code: string,
): Promise<{ accessToken: string; refreshToken?: string; email?: string }> {
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID!.trim(),
    client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
    redirect_uri: googleOAuthRedirectUri(env),
    grant_type: "authorization_code",
  });

  const res = await fetchWithTimeout(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    throw new Error(`Google token exchange failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
  };
  if (!data.access_token) {
    throw new Error("Google token response missing access_token");
  }

  let email: string | undefined;
  try {
    const userRes = await fetchWithTimeout(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    if (userRes.ok) {
      const userJson = (await userRes.json()) as { email?: string };
      if (typeof userJson.email === "string") email = userJson.email;
    }
  } catch {
    // Email display is optional.
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    email,
  };
}

const GOOGLE_TOKEN_CACHE_MAX = 32;
const googleAccessTokenCache = new Map<string, { token: string; expiresAt: number }>();
const googleTokenInFlight = new Map<string, Promise<string | null>>();

export async function refreshGoogleAccessToken(
  env: Pick<AppEnv, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">,
  refreshToken: string,
): Promise<{ accessToken: string; expiresInSeconds: number } | null> {
  if (!isGoogleCalendarOAuthConfigured(env)) return null;
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: env.GOOGLE_CLIENT_ID!.trim(),
    client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
    grant_type: "refresh_token",
  });

  const res = await fetchWithTimeout(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    console.error("Google refresh token failed", res.status);
    return null;
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  const expiresInSeconds =
    typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 60
      ? data.expires_in
      : 3600;
  return { accessToken: data.access_token, expiresInSeconds };
}

export async function getWorkspaceGoogleAccessToken(
  workspace: { googleCalendarRefreshTokenEnc?: string | null },
  env: Pick<
    AppEnv,
    | "GOOGLE_CLIENT_ID"
    | "GOOGLE_CLIENT_SECRET"
    | "NEON_AUTH_COOKIE_SECRET"
    | "TOKEN_ENCRYPTION_KEY"
  >,
): Promise<string | null> {
  const enc = workspace.googleCalendarRefreshTokenEnc;
  if (!enc) return null;
  if (!isGoogleCalendarOAuthConfigured(env)) return null;

  const now = Date.now();
  const cached = googleAccessTokenCache.get(enc);
  if (cached && cached.expiresAt > now) {
    return cached.token;
  }

  const inflight = googleTokenInFlight.get(enc);
  if (inflight) return inflight;

  const promise = (async () => {
    const refreshToken = await decryptSecretToken(enc, env);
    if (!refreshToken) return null;
    const refreshed = await refreshGoogleAccessToken(env, refreshToken);
    if (!refreshed) return null;

    if (googleAccessTokenCache.size >= GOOGLE_TOKEN_CACHE_MAX) {
      googleAccessTokenCache.clear();
    }
    // Keep a 5-minute safety margin before Google token expiry.
    const ttlMs = Math.max(30_000, (refreshed.expiresInSeconds - 300) * 1000);
    googleAccessTokenCache.set(enc, {
      token: refreshed.accessToken,
      expiresAt: Date.now() + ttlMs,
    });
    return refreshed.accessToken;
  })();

  googleTokenInFlight.set(enc, promise);
  try {
    return await promise;
  } finally {
    googleTokenInFlight.delete(enc);
  }
}

export async function listGoogleCalendars(
  accessToken: string,
): Promise<GoogleCalendarItem[]> {
  const res = await fetchWithTimeout(`${GOOGLE_CALENDAR_API}/users/me/calendarList`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    items?: {
      id?: string;
      summary?: string;
      primary?: boolean;
      accessRole?: string;
      backgroundColor?: string;
    }[];
  };
  return (data.items ?? [])
    .filter((item): item is Required<Pick<typeof item, "id">> & typeof item =>
      Boolean(item.id),
    )
    .map((item) => ({
      id: item.id,
      summary: item.summary || item.id,
      primary: Boolean(item.primary),
      accessRole: item.accessRole || "reader",
      backgroundColor: item.backgroundColor,
    }));
}

export async function fetchGoogleFreeBusy(
  accessToken: string,
  calendarIds: string[],
  timeMin: Date,
  timeMax: Date,
): Promise<BusyInterval[]> {
  const ids = calendarIds.length ? calendarIds : ["primary"];
  const res = await fetchWithTimeout(`${GOOGLE_CALENDAR_API}/freeBusy`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      items: ids.map((id) => ({ id })),
    }),
  });
  if (!res.ok) {
    console.error("Google freeBusy failed", res.status);
    return [];
  }

  const data = (await res.json()) as {
    calendars?: Record<string, { busy?: { start?: string; end?: string }[] }>;
  };

  const intervals: BusyInterval[] = [];
  for (const [calId, cal] of Object.entries(data.calendars ?? {})) {
    for (const block of cal.busy ?? []) {
      if (!block.start || !block.end) continue;
      const start = new Date(block.start);
      const end = new Date(block.end);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
      if (end <= start) continue;
      intervals.push({
        start,
        end,
        source: `Google Calendar (${calId === "primary" ? "Primary" : calId})`,
      });
    }
  }
  return intervals;
}

export async function createGoogleCalendarEvent(
  accessToken: string,
  calendarId: string,
  opts: {
    summary: string;
    description?: string | null;
    location?: string | null;
    startsAt: Date;
    endsAt: Date;
    attendeeEmail?: string | null;
    attendeeName?: string | null;
  },
): Promise<string | null> {
  const res = await fetchWithTimeout(
    `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId || "primary")}/events`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        summary: opts.summary,
        description: opts.description ?? undefined,
        location: opts.location ?? undefined,
        start: { dateTime: opts.startsAt.toISOString() },
        end: { dateTime: opts.endsAt.toISOString() },
        ...(opts.attendeeEmail
          ? {
              attendees: [
                {
                  email: opts.attendeeEmail,
                  displayName: opts.attendeeName ?? undefined,
                },
              ],
            }
          : {}),
      }),
    },
  );
  if (!res.ok) {
    console.error("Google event insert failed", res.status, await res.text());
    return null;
  }
  const json = (await res.json()) as { id?: string };
  return json.id ?? null;
}

export async function deleteGoogleCalendarEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
): Promise<void> {
  try {
    await fetchWithTimeout(
      `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId || "primary")}/events/${encodeURIComponent(eventId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
  } catch (err) {
    console.error("Failed to delete Google Calendar event", err);
  }
}

// --- Short per-isolate cache for iCal feed fetches ---

const ICAL_CACHE_TTL_MS = 60_000;
const ICAL_CACHE_MAX_ENTRIES = 60;
const icalFeedCache = new Map<string, { text: string; fetchedAt: number }>();
const icalInFlight = new Map<string, Promise<string | null>>();

async function fetchIcsFeedText(url: string): Promise<string | null> {
  const safeUrl = sanitizePublicHttpsUrl(url);
  if (!safeUrl) return null;

  const now = Date.now();
  const cached = icalFeedCache.get(safeUrl);
  if (cached && now - cached.fetchedAt < ICAL_CACHE_TTL_MS) {
    return cached.text;
  }

  const inflight = icalInFlight.get(safeUrl);
  if (inflight) return inflight;

  const promise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const fetched = await fetchPublicHttps(safeUrl, {
        signal: controller.signal,
        headers: { Accept: "text/calendar, text/plain;q=0.9, */*;q=0.1" },
      });
      if (!fetched || !fetched.response.ok) return null;
      const text = await fetched.response.text();
      // Guard against unexpectedly huge feeds in a Workers isolate.
      if (text.length > 2_000_000) return null;

      if (icalFeedCache.size >= ICAL_CACHE_MAX_ENTRIES) {
        const oldestKey = icalFeedCache.keys().next().value;
        if (oldestKey) icalFeedCache.delete(oldestKey);
      }
      icalFeedCache.set(safeUrl, { text, fetchedAt: Date.now() });
      return text;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();

  icalInFlight.set(safeUrl, promise);
  try {
    return await promise;
  } finally {
    icalInFlight.delete(safeUrl);
  }
}

/**
 * Fetch all external busy blocks for a workspace within [rangeStart, rangeEnd]:
 * merges Google Calendar OAuth FreeBusy (if connected) + any configured private .ics feeds.
 */
export async function getExternalBusyIntervals(
  workspace: {
    timezone: string;
    googleCalendarRefreshTokenEnc?: string | null;
    googleCalendarSelectedIds?: string[] | null;
    externalIcalUrls?: ExternalIcalFeed[] | null;
  },
  env: Pick<
    AppEnv,
    | "GOOGLE_CLIENT_ID"
    | "GOOGLE_CLIENT_SECRET"
    | "NEON_AUTH_COOKIE_SECRET"
    | "TOKEN_ENCRYPTION_KEY"
  >,
  rangeStart: Date,
  rangeEnd: Date,
): Promise<{ intervals: BusyInterval[]; warnings: string[] }> {
  const intervals: BusyInterval[] = [];
  const warnings: string[] = [];

  const tasks: Promise<void>[] = [];

  if (workspace.googleCalendarRefreshTokenEnc && isGoogleCalendarOAuthConfigured(env)) {
    tasks.push(
      (async () => {
        try {
          const accessToken = await getWorkspaceGoogleAccessToken(workspace, env);
          if (!accessToken) {
            warnings.push("Google Calendar connection needs to be re-authorized.");
            return;
          }
          const ids =
            workspace.googleCalendarSelectedIds && workspace.googleCalendarSelectedIds.length
              ? workspace.googleCalendarSelectedIds
              : ["primary"];
          const busy = await fetchGoogleFreeBusy(accessToken, ids, rangeStart, rangeEnd);
          intervals.push(...busy);
        } catch (err) {
          console.error("Google freeBusy sync error", err);
          warnings.push("Could not fetch Google Calendar busy times.");
        }
      })(),
    );
  }

  const feeds = workspace.externalIcalUrls ?? [];
  for (const feed of feeds) {
    tasks.push(
      (async () => {
        const resolvedUrl = await resolveIcalFeedUrl(feed, env);
        const text = resolvedUrl ? await fetchIcsFeedText(resolvedUrl) : null;
        if (!text) {
          warnings.push(`Could not reach iCal feed "${feed.label}".`);
          return;
        }
        const parsed = parseIcsBusyIntervals(
          text,
          rangeStart,
          rangeEnd,
          workspace.timezone,
          feed.label,
        );
        intervals.push(...parsed);
      })(),
    );
  }

  await Promise.all(tasks);
  intervals.sort((a, b) => a.start.getTime() - b.start.getTime());
  return { intervals, warnings };
}
