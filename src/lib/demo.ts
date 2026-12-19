import { eq } from "drizzle-orm";
import type { Db } from "../db";
import {
  clients,
  emailLog,
  jobs,
  packages,
  payments,
  proposalEvents,
  proposalTemplates,
  workspaces,
} from "../db/schema";
import { createId } from "./id";
import { createJobFromPackage, createJobFromProposalTemplate } from "./jobs";
import { addDays } from "./payments-schedule";
import { seedDefaultProposalTemplates } from "./proposals";
import { ensureDefaultMessageTemplates } from "./templates";
import { seedDefaultPackages } from "./workspace";

export const DEFAULT_DEMO_STUDIO_NAME = "Cedar & Light Photography";
export const DEFAULT_DEMO_PHOTOGRAPHER = "Jordan Avery";

function hasDuplicatedPhotographySuffix(
  value: string | null | undefined,
  studioName: string,
): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  return (
    trimmed.toLowerCase() === `${studioName} photography`.toLowerCase() ||
    /\bphotography\s+photography$/i.test(trimmed)
  );
}

function utcNoonOffset(daysFromToday: number): Date {
  const now = new Date();
  const base = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 18, 0, 0),
  );
  return addDays(base, daysFromToday);
}

/**
 * Idempotently populates a fresh demo workspace with realistic sample clients,
 * jobs, payments, proposal activity, questionnaire responses, and a delivered gallery.
 * Also repairs demo workspaces that were provisioned with a duplicated
 * `"… Photography Photography"` name before seeding ran.
 *
 * Returns `true` if sample data or the studio profile was updated, or `false` if already ready.
 */
export async function seedDemoWorkspaceData(
  db: Db,
  workspaceId: string,
  studioNameOverride?: string,
): Promise<boolean> {
  const [workspace, existingClient, existingJob] = await Promise.all([
    db.query.workspaces.findFirst({
      where: eq(workspaces.id, workspaceId),
    }),
    db.query.clients.findFirst({
      where: eq(clients.workspaceId, workspaceId),
      columns: { id: true },
    }),
    db.query.jobs.findFirst({
      where: eq(jobs.workspaceId, workspaceId),
      columns: { id: true },
    }),
  ]);

  if (!workspace) return false;

  const studioName = studioNameOverride?.trim() || DEFAULT_DEMO_STUDIO_NAME;
  const isUncustomized =
    !workspace.brandAccentColor && !workspace.defaultGalleryProvider;
  const hasDuplicatedName =
    hasDuplicatedPhotographySuffix(workspace.name, studioName) ||
    hasDuplicatedPhotographySuffix(workspace.businessName, studioName);
  const photographerNeedsDefault =
    !workspace.photographerName ||
    workspace.photographerName.trim().toLowerCase() === studioName.toLowerCase() ||
    hasDuplicatedPhotographySuffix(workspace.photographerName, studioName);

  let profileUpdated = false;

  if (isUncustomized) {
    await db
      .update(workspaces)
      .set({
        name: studioName,
        businessName: studioName,
        legalName: workspace.legalName || `${studioName}, LLC`,
        photographerName: photographerNeedsDefault
          ? DEFAULT_DEMO_PHOTOGRAPHER
          : workspace.photographerName,
        contactEmail: workspace.contactEmail || "hello@cedarandlight.example",
        contactPhone: workspace.contactPhone || "(303) 555-0194",
        websiteUrl: workspace.websiteUrl || "https://cedarandlight.example",
        studioAddress:
          workspace.studioAddress || "1420 Blake St, Suite 210\nDenver, CO 80202",
        instagramHandle: workspace.instagramHandle || "@cedarandlightphoto",
        brandAccentColor: "#0f766e",
        defaultGalleryProvider: "pic-time",
        updatedAt: new Date(),
      })
      .where(eq(workspaces.id, workspaceId));
    profileUpdated = true;
  } else if (hasDuplicatedName) {
    await db
      .update(workspaces)
      .set({
        name: studioName,
        businessName: studioName,
        ...(photographerNeedsDefault
          ? { photographerName: DEFAULT_DEMO_PHOTOGRAPHER }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(workspaces.id, workspaceId));
    profileUpdated = true;
  }

  if (existingClient || existingJob) {
    return profileUpdated;
  }

  await seedDefaultPackages(db, workspaceId);
  await ensureDefaultMessageTemplates(db, workspaceId);
  await seedDefaultProposalTemplates(db, workspaceId);

  const [workspacePackages, workspaceProposals] = await Promise.all([
    db.query.packages.findMany({
      where: eq(packages.workspaceId, workspaceId),
    }),
    db.query.proposalTemplates.findMany({
      where: eq(proposalTemplates.workspaceId, workspaceId),
    }),
  ]);

  const weddingPkg =
    workspacePackages.find((p) => p.category === "wedding") ?? workspacePackages[0];
  const portraitBasicPkg =
    workspacePackages.find((p) => p.name.toLowerCase().includes("portrait")) ??
    workspacePackages[1] ??
    workspacePackages[0];
  const extendedFamilyPkg =
    workspacePackages.find((p) => p.name.toLowerCase().includes("family")) ??
    workspacePackages[2] ??
    portraitBasicPkg;
  const weddingProposal = workspaceProposals[0];

  if (!weddingPkg || !portraitBasicPkg || !extendedFamilyPkg) {
    return false;
  }

  const now = new Date();

  // 1. Booked upcoming wedding (retainer paid, final due 30d before, signed & questionnaire filled)
  const brooksWedding = await createJobFromPackage(db, {
    workspaceId,
    packageId: weddingPkg.id,
    clientName: "Maya & Ethan Brooks",
    clientEmail: "maya.brooks@example.com",
    secondaryName: "Ethan Brooks",
    secondaryEmail: "ethan.brooks@example.com",
    phone: "(303) 555-0142",
    eventDate: utcNoonOffset(48),
    title: "Brooks Wedding — Evergreen Barn",
    notes: "Outdoor ceremony at 4:30 PM; first look by the aspen grove.",
  });

  const brooksSignedAt = addDays(now, -18);
  const brooksCounterSignedAt = addDays(now, -17);
  await db
    .update(jobs)
    .set({
      status: "booked",
      clientSignedAt: brooksSignedAt,
      clientSignatureName: "Maya Brooks",
      photographerSignedAt: brooksCounterSignedAt,
      photographerSignatureName: DEFAULT_DEMO_PHOTOGRAPHER,
      proposalFirstViewedAt: addDays(now, -21),
      proposalLastViewedAt: brooksSignedAt,
      proposalViewCount: 4,
      questionnaireSentAt: addDays(now, -12),
      questionnaireCompletedAt: addDays(now, -10),
      questionnaireAnswers: {
        arrival: "1:00 PM at the Bridal Cottage",
        location: "Evergreen Lake House & Barn, 29612 Upper Bear Creek Rd, Evergreen, CO",
        must_have: "First look with dad, golden-hour portraits by the lake, sparkler exit",
        avoid: "Prefer candid reception moments over posed table shots",
        contacts: "Clara Chen (Wedding Planner) — (303) 555-0177",
      },
      updatedAt: now,
    })
    .where(eq(jobs.id, brooksWedding.jobId));

  const brooksPayments = await db.query.payments.findMany({
    where: eq(payments.jobId, brooksWedding.jobId),
  });
  const brooksRetainer = brooksPayments.find((p) => p.kind === "retainer");
  if (brooksRetainer) {
    await db
      .update(payments)
      .set({
        status: "completed",
        paidAt: brooksSignedAt,
        provider: "paypal",
        updatedAt: brooksSignedAt,
      })
      .where(eq(payments.id, brooksRetainer.id));
  }

  const brooksEmailId = createId();
  await db.insert(emailLog).values({
    id: brooksEmailId,
    workspaceId,
    jobId: brooksWedding.jobId,
    kind: "proposal",
    toEmail: "maya.brooks@example.com",
    subject: `Your wedding proposal from ${studioName}`,
    provider: "resend",
    deliveredAt: addDays(now, -22),
    firstOpenedAt: addDays(now, -21),
    lastOpenedAt: addDays(now, -18),
    openCount: 3,
    firstClickedAt: addDays(now, -21),
    lastClickedAt: addDays(now, -18),
    clickCount: 2,
    sentAt: addDays(now, -22),
  });

  await db.insert(proposalEvents).values([
    {
      id: createId(),
      workspaceId,
      jobId: brooksWedding.jobId,
      emailLogId: brooksEmailId,
      type: "email_sent",
      metadata: { kind: "proposal", sent: true },
      createdAt: addDays(now, -22),
    },
    {
      id: createId(),
      workspaceId,
      jobId: brooksWedding.jobId,
      emailLogId: brooksEmailId,
      type: "email_opened",
      createdAt: addDays(now, -21),
    },
    {
      id: createId(),
      workspaceId,
      jobId: brooksWedding.jobId,
      type: "proposal_viewed",
      createdAt: addDays(now, -21),
    },
    {
      id: createId(),
      workspaceId,
      jobId: brooksWedding.jobId,
      type: "contract_signed",
      metadata: { method: "typed_name" },
      createdAt: brooksSignedAt,
    },
    {
      id: createId(),
      workspaceId,
      jobId: brooksWedding.jobId,
      type: "payment_completed",
      metadata: { kind: "retainer", amountCents: 150_000 },
      createdAt: brooksSignedAt,
    },
    {
      id: createId(),
      workspaceId,
      jobId: brooksWedding.jobId,
      type: "questionnaire_submitted",
      createdAt: addDays(now, -10),
    },
  ]);

  // 2. Open interactive wedding proposal (awaiting package + add-on selection in client portal)
  if (weddingProposal) {
    const riveraProposal = await createJobFromProposalTemplate(db, {
      workspaceId,
      proposalTemplateId: weddingProposal.id,
      clientName: "Elena & Lucas Rivera",
      clientEmail: "elena.rivera@example.com",
      secondaryName: "Lucas Rivera",
      secondaryEmail: "lucas.rivera@example.com",
      phone: "(720) 555-0163",
      eventDate: utcNoonOffset(76),
      title: "Rivera Wedding Proposal — Botanical Gardens",
      notes: "Interested in 8 or 10 hours plus engagement session add-on.",
    });

    await db
      .update(jobs)
      .set({
        proposalFirstViewedAt: addDays(now, -2),
        proposalLastViewedAt: new Date(now.getTime() - 4 * 60 * 60_000),
        proposalViewCount: 3,
        updatedAt: now,
      })
      .where(eq(jobs.id, riveraProposal.jobId));

    const riveraEmailId = createId();
    await db.insert(emailLog).values({
      id: riveraEmailId,
      workspaceId,
      jobId: riveraProposal.jobId,
      kind: "proposal",
      toEmail: "elena.rivera@example.com",
      subject: `Your wedding proposal from ${studioName}`,
      provider: "resend",
      deliveredAt: addDays(now, -3),
      firstOpenedAt: addDays(now, -2),
      lastOpenedAt: new Date(now.getTime() - 4 * 60 * 60_000),
      openCount: 2,
      firstClickedAt: addDays(now, -2),
      lastClickedAt: new Date(now.getTime() - 4 * 60 * 60_000),
      clickCount: 2,
      sentAt: addDays(now, -3),
    });

    await db.insert(proposalEvents).values([
      {
        id: createId(),
        workspaceId,
        jobId: riveraProposal.jobId,
        emailLogId: riveraEmailId,
        type: "email_sent",
        metadata: { kind: "proposal", sent: true },
        createdAt: addDays(now, -3),
      },
      {
        id: createId(),
        workspaceId,
        jobId: riveraProposal.jobId,
        emailLogId: riveraEmailId,
        type: "email_opened",
        createdAt: addDays(now, -2),
      },
      {
        id: createId(),
        workspaceId,
        jobId: riveraProposal.jobId,
        type: "proposal_viewed",
        createdAt: new Date(now.getTime() - 4 * 60 * 60_000),
      },
    ]);
  }

  // 3. Contract signed, awaiting photographer counter-sign & retainer payment
  const patelFamily = await createJobFromPackage(db, {
    workspaceId,
    packageId: extendedFamilyPkg.id,
    clientName: "Hannah Patel",
    clientEmail: "hannah.patel@example.com",
    phone: "(720) 555-0188",
    eventDate: utcNoonOffset(19),
    title: "Patel Extended Family Session",
    notes: "Three generations (11 people) at Chautauqua Park.",
  });

  const patelSignedAt = addDays(now, -2);
  await db
    .update(jobs)
    .set({
      status: "contract_signed",
      clientSignedAt: patelSignedAt,
      clientSignatureName: "Hannah Patel",
      proposalFirstViewedAt: addDays(now, -3),
      proposalLastViewedAt: patelSignedAt,
      proposalViewCount: 2,
      updatedAt: now,
    })
    .where(eq(jobs.id, patelFamily.jobId));

  await db.insert(proposalEvents).values([
    {
      id: createId(),
      workspaceId,
      jobId: patelFamily.jobId,
      type: "proposal_viewed",
      createdAt: addDays(now, -3),
    },
    {
      id: createId(),
      workspaceId,
      jobId: patelFamily.jobId,
      type: "contract_signed",
      metadata: { method: "typed_name" },
      createdAt: patelSignedAt,
    },
  ]);

  // 4. Booked upcoming portrait session (paid in full this month)
  const fosterPortrait = await createJobFromPackage(db, {
    workspaceId,
    packageId: portraitBasicPkg.id,
    clientName: "Liam Foster",
    clientEmail: "liam.foster@example.com",
    phone: "(303) 555-0129",
    eventDate: utcNoonOffset(10),
    title: "Foster Senior Portraits — RiNo Arts District",
    notes: "Two outfit changes; sunset start around 5:30 PM.",
  });

  const fosterBookedAt = addDays(now, -6);
  await db
    .update(jobs)
    .set({
      status: "booked",
      clientSignedAt: fosterBookedAt,
      clientSignatureName: "Liam Foster",
      photographerSignedAt: addDays(now, -5),
      photographerSignatureName: DEFAULT_DEMO_PHOTOGRAPHER,
      proposalFirstViewedAt: addDays(now, -7),
      proposalLastViewedAt: fosterBookedAt,
      proposalViewCount: 2,
      updatedAt: now,
    })
    .where(eq(jobs.id, fosterPortrait.jobId));

  await db
    .update(payments)
    .set({
      status: "completed",
      paidAt: fosterBookedAt,
      provider: "paypal",
      updatedAt: fosterBookedAt,
    })
    .where(eq(payments.jobId, fosterPortrait.jobId));

  // 5. Completed portrait session with delivered final image gallery
  const bennettPortrait = await createJobFromPackage(db, {
    workspaceId,
    packageId: portraitBasicPkg.id,
    clientName: "Chloe & Noah Bennett",
    clientEmail: "chloe.bennett@example.com",
    secondaryName: "Noah Bennett",
    secondaryEmail: "noah.bennett@example.com",
    eventDate: utcNoonOffset(-14),
    title: "Bennett Engagement Session — Red Rocks",
    notes: "Gallery delivered via Pic-Time.",
  });

  const bennettBookedAt = addDays(now, -28);
  await db
    .update(jobs)
    .set({
      status: "completed",
      clientSignedAt: bennettBookedAt,
      clientSignatureName: "Chloe Bennett",
      photographerSignedAt: addDays(now, -27),
      photographerSignatureName: DEFAULT_DEMO_PHOTOGRAPHER,
      galleryProvider: "pic-time",
      galleryUrl: "https://cedarandlight.pic-time.com/demo-bennett-engagement",
      galleryDownloadPin: "4821",
      galleryMessage:
        "Thank you both for such a joyful golden-hour session! Your full high-resolution gallery is ready to view, favorite, and download.",
      gallerySharedAt: addDays(now, -5),
      galleryViewedAt: addDays(now, -4),
      galleryExpiresAt: addDays(now, 175),
      updatedAt: now,
    })
    .where(eq(jobs.id, bennettPortrait.jobId));

  await db
    .update(payments)
    .set({
      status: "completed",
      paidAt: bennettBookedAt,
      provider: "paypal",
      updatedAt: bennettBookedAt,
    })
    .where(eq(payments.jobId, bennettPortrait.jobId));

  // 6. Recently completed wedding (populates historical received revenue in Reports)
  const kimWedding = await createJobFromPackage(db, {
    workspaceId,
    packageId: weddingPkg.id,
    clientName: "Sofia & Marcus Kim",
    clientEmail: "sofia.kim@example.com",
    secondaryName: "Marcus Kim",
    secondaryEmail: "marcus.kim@example.com",
    eventDate: utcNoonOffset(-26),
    title: "Kim Wedding — Denver Botanic Gardens",
    notes: "Full-day wedding; paid in full.",
  });

  const kimRetainerPaidAt = addDays(now, -62);
  const kimFinalPaidAt = addDays(now, -34);
  await db
    .update(jobs)
    .set({
      status: "completed",
      clientSignedAt: kimRetainerPaidAt,
      clientSignatureName: "Sofia Kim",
      photographerSignedAt: addDays(now, -61),
      photographerSignatureName: DEFAULT_DEMO_PHOTOGRAPHER,
      updatedAt: now,
    })
    .where(eq(jobs.id, kimWedding.jobId));

  const kimPayments = await db.query.payments.findMany({
    where: eq(payments.jobId, kimWedding.jobId),
  });
  for (const payment of kimPayments) {
    const paidAt = payment.kind === "retainer" ? kimRetainerPaidAt : kimFinalPaidAt;
    await db
      .update(payments)
      .set({
        status: "completed",
        paidAt,
        provider: "paypal",
        updatedAt: paidAt,
      })
      .where(eq(payments.id, payment.id));
  }

  return true;
}
