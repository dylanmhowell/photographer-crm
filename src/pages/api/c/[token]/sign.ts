import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { jobs } from "../../../../db/schema";
import { getJobByClientToken } from "../../../../lib/jobs";
import { getAppContext } from "../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const { db } = await getAppContext(context);
  const token = context.params.token!;
  const job = await getJobByClientToken(db, token);
  if (!job) return new Response("Not found", { status: 404 });

  const form = await context.request.formData();
  const signatureName = String(form.get("signatureName") ?? "").trim();
  if (!signatureName) {
    return context.redirect(`/c/${token}?notice=Please%20type%20your%20name`);
  }

  if (!job.clientSignedAt) {
    await db
      .update(jobs)
      .set({
        clientSignedAt: new Date(),
        clientSignatureName: signatureName,
        status: job.status === "lead" ? "proposal" : job.status,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, job.id));
  }

  return context.redirect(`/c/${token}?notice=Contract%20signed`);
};
