import { and, desc, eq, ne } from "drizzle-orm";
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
  type PackageAutomations,
  type PaymentSchedule,
  type ProposalSelection,
  type ProposalSnapshot,
} from "../db/schema";
import { createClientToken, createId } from "./id";
import { planPayments } from "./payments-schedule";
import {
  canClientEditProposalSelection,
  describePaymentTerms,
  renderProposalContract,
} from "./proposals";
import { renderContractTemplate } from "./workspace";

export type CreateJobInput = {
  workspaceId: string;
  packageId: string;
  /** Optional existing client id in this workspace to attach the job to */
  existingClientId?: string;
  clientName: string;
  clientEmail: string;
  secondaryName?: string;
  secondaryEmail?: string;
  phone?: string;
  eventDate: Date;
  title?: string;
  notes?: string;
  /** Override package default total (cents) */
  packageTotalCents?: number;
};

export type CreateJobFromProposalInput = {
  workspaceId: string;
  proposalTemplateId: string;
  existingClientId?: string;
  clientName: string;
  clientEmail: string;
  secondaryName?: string;
  secondaryEmail?: string;
  phone?: string;
  eventDate: Date;
  title?: string;
  notes?: string;
};

async function upsertJobClient(
  db: Db,
  input: {
    workspaceId: string;
    existingClientId?: string;
    clientName: string;
    clientEmail: string;
    secondaryName?: string;
    secondaryEmail?: string;
    phone?: string;
  },
): Promise<string> {
  if (input.existingClientId) {
    const existingClient = await db.query.clients.findFirst({
      where: and(
        eq(clients.id, input.existingClientId),
        eq(clients.workspaceId, input.workspaceId),
      ),
    });
    if (!existingClient) throw new Error("Client not found");
    await db
      .update(clients)
      .set({
        name: input.clientName,
        email: input.clientEmail,
        phone: input.phone ?? existingClient.phone,
        secondaryName: input.secondaryName ?? existingClient.secondaryName,
        secondaryEmail: input.secondaryEmail ?? existingClient.secondaryEmail,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(clients.id, existingClient.id),
          eq(clients.workspaceId, input.workspaceId),
        ),
      );
    return existingClient.id;
  }

  const clientId = createId();
  await db.insert(clients).values({
    id: clientId,
    workspaceId: input.workspaceId,
    name: input.clientName,
    email: input.clientEmail,
    phone: input.phone,
    secondaryName: input.secondaryName,
    secondaryEmail: input.secondaryEmail,
  });
  return clientId;
}

export async function createJobFromPackage(db: Db, input: CreateJobInput) {
  const pkg = await db.query.packages.findFirst({
    where: and(
      eq(packages.id, input.packageId),
      eq(packages.workspaceId, input.workspaceId),
    ),
  });
  if (!pkg) throw new Error("Package not found");

  const workspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, input.workspaceId),
  });
  if (!workspace) throw new Error("Workspace not found");

  const clientId = await upsertJobClient(db, input);

  const totalCents = input.packageTotalCents ?? pkg.priceCents;
  const schedule = pkg.paymentSchedule as PaymentSchedule;
  const automations = pkg.automations as PackageAutomations;
  const jobId = createId();
  const clientToken = createClientToken();
  const title =
    input.title?.trim() ||
    `${pkg.name} — ${input.clientName}`;

  const contractTemplate =
    pkg.contractBody || workspace.defaultContractBody || "Photography Agreement";

  const contractBody = renderContractTemplate(contractTemplate, {
    businessName: workspace.businessName || workspace.name,
    clientName: input.clientName,
    eventDate: input.eventDate.toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: workspace.timezone,
    }),
    packageName: pkg.name,
    selectedAddons: "None",
    packageTotal: `$${(totalCents / 100).toFixed(2)}`,
    paymentTerms: describePaymentTerms(schedule),
  });

  await db.insert(jobs).values({
    id: jobId,
    workspaceId: input.workspaceId,
    clientId,
    packageId: pkg.id,
    title,
    status: "proposal",
    eventDate: input.eventDate,
    packageTotalCents: totalCents,
    paymentSchedule: schedule,
    automations,
    clientToken,
    contractBody,
    notes: input.notes,
  });

  const planned = planPayments(totalCents, schedule, input.eventDate);
  if (planned.length) {
    await db.insert(payments).values(
      planned.map((p) => ({
        id: createId(),
        workspaceId: input.workspaceId,
        jobId,
        kind: p.kind,
        status: "pending" as const,
        amountCents: p.amountCents,
        dueAt: p.dueAt,
      })),
    );
  }

  return { jobId, clientToken };
}

export async function createJobFromProposalTemplate(
  db: Db,
  input: CreateJobFromProposalInput,
) {
  const template = await db.query.proposalTemplates.findFirst({
    where: and(
      eq(proposalTemplates.id, input.proposalTemplateId),
      eq(proposalTemplates.workspaceId, input.workspaceId),
    ),
  });
  if (!template) throw new Error("Proposal template not found");
  if (!template.options.length) {
    throw new Error("Proposal template has no package options");
  }

  const workspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, input.workspaceId),
  });
  if (!workspace) throw new Error("Workspace not found");

  const clientId = await upsertJobClient(db, input);

  const schedule = template.paymentSchedule as PaymentSchedule;
  const automations = template.automations as PackageAutomations;
  const contractTemplate =
    template.contractBody || workspace.defaultContractBody || "Photography Agreement";

  const snapshot: ProposalSnapshot = {
    templateName: template.name,
    intro: template.intro ?? null,
    packageSectionTitle: template.packageSectionTitle,
    addonsSectionTitle: template.addonsSectionTitle,
    options: template.options,
    addons: template.addons,
    contractTemplate,
    questionnaireTemplate: template.questionnaireTemplate ?? undefined,
  };

  const jobId = createId();
  const clientToken = createClientToken();
  const title = input.title?.trim() || `${template.name} — ${input.clientName}`;

  await db.insert(jobs).values({
    id: jobId,
    workspaceId: input.workspaceId,
    clientId,
    packageId: null,
    proposalTemplateId: template.id,
    proposalSnapshot: snapshot,
    proposalSelection: null,
    title,
    status: "proposal",
    eventDate: input.eventDate,
    packageTotalCents: 0,
    paymentSchedule: schedule,
    automations,
    clientToken,
    contractBody: null,
    notes: input.notes,
  });

  return { jobId, clientToken };
}

export type ApplyProposalSelectionResult =
  | { ok: true; selection: ProposalSelection; totalCents: number }
  | {
      ok: false;
      reason:
        | "not_configurable"
        | "selection_locked"
        | "package_required"
        | "invalid_addon";
    };

export async function applyProposalSelection(
  db: Db,
  params: {
    job: NonNullable<Awaited<ReturnType<typeof getJobByClientToken>>>;
    packageOptionId: string;
    addonIds: string[];
  },
): Promise<ApplyProposalSelectionResult> {
  const { job, packageOptionId, addonIds } = params;
  const snapshot = job.proposalSnapshot;

  if (!snapshot) {
    return { ok: false, reason: "not_configurable" };
  }

  if (!canClientEditProposalSelection(job)) {
    return { ok: false, reason: "selection_locked" };
  }

  const chosenOption = snapshot.options.find((o) => o.id === packageOptionId);
  if (!chosenOption) {
    return { ok: false, reason: "package_required" };
  }

  const uniqueAddonIds = Array.from(new Set(addonIds.filter(Boolean)));
  const addonById = new Map(snapshot.addons.map((a) => [a.id, a]));
  const chosenAddons: { id: string; name: string; priceCents: number }[] = [];

  for (const addonId of uniqueAddonIds) {
    const addon = addonById.get(addonId);
    if (!addon) {
      return { ok: false, reason: "invalid_addon" };
    }
    chosenAddons.push({
      id: addon.id,
      name: addon.name,
      priceCents: addon.priceCents,
    });
  }

  const totalCents =
    chosenOption.priceCents +
    chosenAddons.reduce((sum, addon) => sum + addon.priceCents, 0);

  const selection: ProposalSelection = {
    packageOptionId: chosenOption.id,
    packageName: chosenOption.name,
    packagePriceCents: chosenOption.priceCents,
    addons: chosenAddons,
    confirmedAt: new Date().toISOString(),
  };

  const contractTemplate =
    snapshot.contractTemplate ||
    job.workspace.defaultContractBody ||
    "Photography Agreement";

  const contractBody = renderProposalContract({
    template: contractTemplate,
    businessName: job.workspace.businessName || job.workspace.name,
    clientName: job.client.name,
    eventDate: job.eventDate,
    timezone: job.workspace.timezone,
    packageName: chosenOption.name,
    addons: chosenAddons,
    totalCents,
    schedule: job.paymentSchedule,
  });

  const now = new Date();
  await db
    .update(jobs)
    .set({
      proposalSelection: selection,
      packageTotalCents: totalCents,
      contractBody,
      // Reset any unsigned SignWell document so the new contract is signed.
      signwellDocumentId: null,
      signwellStatus: null,
      updatedAt: now,
    })
    .where(eq(jobs.id, job.id));

  // Replace pending payments with a fresh schedule for the chosen total.
  await db
    .delete(payments)
    .where(and(eq(payments.jobId, job.id), ne(payments.status, "completed")));

  const planned = planPayments(totalCents, job.paymentSchedule, job.eventDate);
  if (planned.length) {
    await db.insert(payments).values(
      planned.map((p) => ({
        id: createId(),
        workspaceId: job.workspaceId,
        jobId: job.id,
        kind: p.kind,
        status: "pending" as const,
        amountCents: p.amountCents,
        dueAt: p.dueAt,
      })),
    );
  }

  return { ok: true, selection, totalCents };
}

export async function getJobForWorkspace(db: Db, workspaceId: string, jobId: string) {
  return db.query.jobs.findFirst({
    where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId)),
    with: {
      client: true,
      package: true,
      proposalTemplate: true,
      payments: true,
      emailLogs: {
        orderBy: [desc(emailLog.sentAt)],
        limit: 20,
      },
      proposalEvents: {
        orderBy: [desc(proposalEvents.createdAt)],
        limit: 50,
      },
    },
  });
}

export async function getJobByClientToken(db: Db, token: string) {
  return db.query.jobs.findFirst({
    where: eq(jobs.clientToken, token),
    with: {
      client: true,
      package: true,
      proposalTemplate: true,
      payments: true,
      workspace: true,
    },
  });
}
