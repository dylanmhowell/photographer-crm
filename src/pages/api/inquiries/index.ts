import type { APIRoute } from "astro";
import {
  createInquiry,
  normalizeInquirySource,
  parseInquiryPayload,
} from "../../../lib/inquiries";
import { requirePhotographer } from "../../../lib/request";

/** Manually log an inquiry that arrived by DM, phone, or email. */
export const POST: APIRoute = async (context) => {
  const { user, workspace, db, env } = await requirePhotographer(context);
  if (!user || !workspace) return context.redirect("/login");

  const form = await context.request.formData();
  const payload: Record<string, string> = {};
  for (const key of ["name", "email", "phone", "partner_name", "event_type", "event_date", "location", "message"]) {
    payload[key] = String(form.get(key) ?? "");
  }

  const parsed = parseInquiryPayload(payload);
  if (!parsed.ok) return context.redirect("/app/inquiries/new?error=invalid_inquiry");

  const sourceDetail = String(form.get("source_detail") ?? "").trim().slice(0, 200) || null;
  const inquiry = await createInquiry({
    db,
    env,
    workspace,
    input: parsed.data,
    intakeMethod: "manual",
    source: normalizeInquirySource(String(form.get("source") ?? "")) ?? "other",
    sourceDetail,
  });

  return context.redirect(
    `/app/inquiries/${encodeURIComponent(inquiry.id)}?notice=inquiry_created`,
  );
};
