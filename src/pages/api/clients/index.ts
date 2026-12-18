import type { APIRoute } from "astro";
import { z } from "zod";
import { clients } from "../../../db/schema";
import { createId } from "../../../lib/id";
import { requirePhotographer } from "../../../lib/request";

const optionalEmailSchema = z.union([
  z.literal(""),
  z.string().trim().max(254).pipe(z.email()),
]);

const createClientSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(254).pipe(z.email()),
  phone: z.string().trim().max(40).optional(),
  secondaryName: z.string().trim().max(120).optional(),
  secondaryEmail: optionalEmailSchema,
  notes: z.string().trim().max(5_000).optional(),
});

export const POST: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return context.redirect("/login");
  }

  const form = await context.request.formData();
  const parsed = createClientSchema.safeParse({
    name: String(form.get("name") ?? ""),
    email: String(form.get("email") ?? ""),
    phone: String(form.get("phone") ?? "").trim() || undefined,
    secondaryName: String(form.get("secondaryName") ?? "").trim() || undefined,
    secondaryEmail: String(form.get("secondaryEmail") ?? "").trim(),
    notes: String(form.get("notes") ?? "").trim() || undefined,
  });

  if (!parsed.success) {
    return context.redirect("/app/clients/new?error=invalid_client");
  }

  const data = parsed.data;
  const clientId = createId();

  try {
    await db.insert(clients).values({
      id: clientId,
      workspaceId: workspace.id,
      name: data.name,
      email: data.email,
      phone: data.phone ?? null,
      secondaryName: data.secondaryName ?? null,
      secondaryEmail: data.secondaryEmail || null,
      notes: data.notes ?? null,
    });
    return context.redirect(
      `/app/clients/${encodeURIComponent(clientId)}?notice=client_created`,
    );
  } catch (error) {
    console.error("Failed to create client", error);
    return context.redirect("/app/clients/new?error=client_create_failed");
  }
};
