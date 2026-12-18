import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db";
import {
  clients,
  emailLog,
  jobs,
  packages,
  payments,
  proposalEvents,
  workspaces,
  type PackageAutomations,
  type PaymentSchedule,
} from "../db/schema";
import { createClientToken, createId } from "./id";
import { planPayments } from "./payments-schedule";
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

  let clientId: string;
  if (input.existingClientId) {
    const existingClient = await db.query.clients.findFirst({
      where: and(
        eq(clients.id, input.existingClientId),
        eq(clients.workspaceId, input.workspaceId),
      ),
    });
    if (!existingClient) throw new Error("Client not found");
    clientId = existingClient.id;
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
        and(eq(clients.id, clientId), eq(clients.workspaceId, input.workspaceId)),
      );
  } else {
    clientId = createId();
    await db.insert(clients).values({
      id: clientId,
      workspaceId: input.workspaceId,
      name: input.clientName,
      email: input.clientEmail,
      phone: input.phone,
      secondaryName: input.secondaryName,
      secondaryEmail: input.secondaryEmail,
    });
  }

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
    packageTotal: `$${(totalCents / 100).toFixed(2)}`,
    paymentTerms:
      schedule.mode === "pay_in_full"
        ? "Payment in full reserves the session date."
        : schedule.retainerType === "fixed"
          ? `$${(schedule.retainerValue / 100).toFixed(2)} retainer due to book; balance due ${schedule.finalDueDaysBefore} days before the event.`
          : `${schedule.retainerValue}% retainer due to book; balance due ${schedule.finalDueDaysBefore} days before the event.`,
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

export async function getJobForWorkspace(db: Db, workspaceId: string, jobId: string) {
  return db.query.jobs.findFirst({
    where: and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId)),
    with: {
      client: true,
      package: true,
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
      payments: true,
      workspace: true,
    },
  });
}
