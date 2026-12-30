import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { workspaces } from "../../../db/schema";
import { recordSecurityEvent } from "../../../lib/mfa";
import { requirePhotographer } from "../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  await db
    .update(workspaces)
    .set({
      googleCalendarAccountEmail: null,
      googleCalendarRefreshTokenEnc: null,
      googleCalendarSelectedIds: null,
      googleCalendarWriteId: null,
      updatedAt: new Date(),
    })
    .where(eq(workspaces.id, workspace.id));

  await recordSecurityEvent(db, {
    workspaceId: workspace.id,
    userId: user.id,
    type: "google_disconnected",
    request: context.request,
  });

  return context.redirect("/app/scheduling?notice=google_disconnected");
};
