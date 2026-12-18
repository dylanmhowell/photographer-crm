import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { clients, jobs } from "../../../db/schema";
import { requirePhotographer } from "../../../lib/request";

const optionalEmailSchema = z.union([
  z.literal(""),
  z.string().trim().max(254).pipe(z.email()),
]);

const updateClientSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(254).pipe(z.email()),
  phone: z.string().trim().max(40),
  secondaryName: z.string().trim().max(120),
  secondaryEmail: optionalEmailSchema,
  notes: z.string().trim().max(5_000),
});

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const clientId = context.params.id;
  if (!clientId) {
    return context.redirect("/app/clients");
  }

  const existing = await db.query.clients.findFirst({
    where: and(eq(clients.id, clientId), eq(clients.workspaceId, workspace.id)),
  });

  if (!existing) {
    return context.redirect("/app/clients?error=client_not_found");
  }

  const form = await context.request.formData();
  const intent = String(form.get("intent") ?? "update");

  if (intent === "delete") {
    const linkedJob = await db.query.jobs.findFirst({
      where: and(
        eq(jobs.clientId, existing.id),
        eq(jobs.workspaceId, workspace.id),
      ),
    });

    if (linkedJob) {
      return context.redirect(
        `/app/clients/${encodeURIComponent(existing.id)}?error=client_has_jobs`,
      );
    }

    await db
      .delete(clients)
      .where(
        and(eq(clients.id, existing.id), eq(clients.workspaceId, workspace.id)),
      );

    return context.redirect("/app/clients?notice=client_deleted");
  }

  const parsed = updateClientSchema.safeParse({
    name: String(form.get("name") ?? ""),
    email: String(form.get("email") ?? ""),
    phone: String(form.get("phone") ?? ""),
    secondaryName: String(form.get("secondaryName") ?? ""),
    secondaryEmail: String(form.get("secondaryEmail") ?? "").trim(),
    notes: String(form.get("notes") ?? ""),
  });

  if (!parsed.success) {
    return context.redirect(
      `/app/clients/${encodeURIComponent(existing.id)}?error=invalid_client`,
    );
  }

  const data = parsed.data;

  try {
    await db
      .update(clients)
      .set({
        name: data.name,
        email: data.email,
        phone: data.phone || null,
        secondaryName: data.secondaryName || null,
        secondaryEmail: data.secondaryEmail || null,
        notes: data.notes || null,
        updatedAt: new Date(),
      })
      .where(
        and(eq(clients.id, existing.id), eq(clients.workspaceId, workspace.id)),
      );

    return context.redirect(
      `/app/clients/${encodeURIComponent(existing.id)}?notice=client_updated`,
    );
  } catch (error) {
    console.error("Failed to update client", error);
    return context.redirect(
      `/app/clients/${encodeURIComponent(existing.id)}?error=client_update_failed`,
    );
  }
};
