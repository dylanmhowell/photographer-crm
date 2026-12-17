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
  const answers: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string" && value.trim()) {
      answers[key] = value.trim();
    }
  }

  await db
    .update(jobs)
    .set({
      questionnaireAnswers: answers,
      questionnaireCompletedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, job.id));

  return context.redirect(`/c/${token}?notice=Questionnaire%20submitted`);
};
