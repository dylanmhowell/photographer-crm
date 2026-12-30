import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { workspaces, type ExternalIcalFeed } from "../../../db/schema";
import { extractSafeHostLabel } from "../../../lib/crypto";
import { encryptIcalFeedUrl } from "../../../lib/google-calendar";
import { createId } from "../../../lib/id";
import { requirePhotographer } from "../../../lib/request";
import { sanitizePublicHttpsUrl } from "../../../lib/security";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const form = await context.request.formData();
  const section = String(form.get("section") ?? "all");

  const update: Partial<typeof workspaces.$inferInsert> = {
    updatedAt: new Date(),
  };

  if (section === "location" || section === "all") {
    const locationLabel = String(form.get("locationLabel") ?? "").trim().slice(0, 120);
    const latRaw = String(form.get("latitude") ?? "").trim();
    const lngRaw = String(form.get("longitude") ?? "").trim();

    if (latRaw || lngRaw) {
      if (!latRaw || !lngRaw) {
        return context.redirect("/app/scheduling?notice=invalid_coordinates");
      }
      const lat = Number(latRaw);
      const lng = Number(lngRaw);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        return context.redirect("/app/scheduling?notice=invalid_coordinates");
      }
      update.latitude = lat;
      update.longitude = lng;
    } else {
      update.latitude = null;
      update.longitude = null;
    }
    update.locationLabel = locationLabel || null;
  }

  if (section === "google_calendars" || section === "all") {
    if (form.has("googleCalendarSubmitted")) {
      const selected = form
        .getAll("googleCalendarSelectedIds")
        .map((v) => String(v).trim())
        .filter(Boolean)
        .slice(0, 25);
      const writeId = String(form.get("googleCalendarWriteId") ?? "primary").trim() || "primary";
      update.googleCalendarSelectedIds = selected.length ? selected : ["primary"];
      update.googleCalendarWriteId = writeId;
    }
  }

  if (section === "add_ical") {
    const label = String(form.get("icalLabel") ?? "").trim().slice(0, 80) || "Google Calendar";
    const rawUrl = String(form.get("icalUrl") ?? "").trim();
    const safeUrl = sanitizePublicHttpsUrl(rawUrl);
    if (!safeUrl) {
      return context.redirect("/app/scheduling?notice=invalid_ical_url");
    }
    const existing = workspace.externalIcalUrls ?? [];
    const urlEnc = await encryptIcalFeedUrl(safeUrl, env);
    const nextFeeds: ExternalIcalFeed[] = [
      ...existing.slice(0, 9),
      {
        id: createId(),
        label,
        urlEnc,
        host: extractSafeHostLabel(safeUrl),
      },
    ];
    update.externalIcalUrls = nextFeeds;
  }

  if (section === "remove_ical") {
    const feedId = String(form.get("feedId") ?? "").trim();
    const existing = workspace.externalIcalUrls ?? [];
    update.externalIcalUrls = existing.filter((f) => f.id !== feedId);
  }

  await db.update(workspaces).set(update).where(eq(workspaces.id, workspace.id));
  return context.redirect("/app/scheduling?notice=calendar_settings_saved");
};
