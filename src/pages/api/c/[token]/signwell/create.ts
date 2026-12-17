import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { jobs } from "../../../../../db/schema";
import { getJobByClientToken } from "../../../../../lib/jobs";
import { getAppContext } from "../../../../../lib/request";
import {
  createSignWellDocument,
  getSignWellDocument,
  isSignWellConfigured,
  recipientSigningUrl,
} from "../../../../../lib/signwell";

export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);
  const token = context.params.token!;
  const job = await getJobByClientToken(db, token);

  if (!job || !job.workspace || !job.client) {
    return new Response("Not found", { status: 404 });
  }

  if (job.clientSignedAt) {
    return context.redirect(`/c/${token}?notice=Contract%20already%20signed`);
  }

  if (!isSignWellConfigured(env)) {
    return context.redirect(`/c/${token}?notice=E-sign%20is%20not%20configured`);
  }

  if (!job.contractBody?.trim()) {
    return context.redirect(`/c/${token}?notice=Contract%20is%20empty`);
  }

  const studioName =
    job.workspace.businessName?.trim() || job.workspace.name;
  const redirectUrl = new URL(
    `/c/${token}?notice=Thanks%20—%20signature%20received`,
    env.APP_URL,
  ).toString();
  const declineRedirectUrl = new URL(
    `/c/${token}?notice=Signing%20declined`,
    env.APP_URL,
  ).toString();

  try {
    let documentId = job.signwellDocumentId;
    let signingUrl: string | null = null;

    if (documentId) {
      const existing = await getSignWellDocument(env, documentId);
      signingUrl = recipientSigningUrl(existing, job.client.email);
      if (!signingUrl) {
        documentId = null;
      }
    }

    if (!documentId) {
      const photographerEmail = job.workspace.contactEmail?.trim();
      const photographer = photographerEmail
        ? {
            email: photographerEmail,
            name: studioName,
          }
        : null;

      const created = await createSignWellDocument(env, {
        name: job.title,
        studioName,
        contractBody: job.contractBody,
        jobId: job.id,
        clientToken: token,
        client: {
          name: job.client.name,
          email: job.client.email,
        },
        photographer,
        redirectUrl,
        declineRedirectUrl,
      });

      documentId = created.id;
      signingUrl = recipientSigningUrl(created, job.client.email);

      await db
        .update(jobs)
        .set({
          signwellDocumentId: created.id,
          signwellStatus: created.status,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
    }

    if (!signingUrl) {
      return context.redirect(
        `/c/${token}?notice=Could%20not%20open%20signing%20page`,
      );
    }

    return context.redirect(signingUrl);
  } catch (err) {
    console.error("SignWell create failed", err);
    return context.redirect(
      `/c/${token}?notice=SignWell%20error%20—%20try%20again%20or%20type%20your%20name`,
    );
  }
};
