import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db";
import { clients, emailLog, jobs } from "../db/schema";
import { amountPaid, balanceDueCents } from "./payments-schedule";

export type ClientStage = "client" | "past_client" | "proposal" | "lead";

const CLIENT_STAGE_STYLES: Record<ClientStage, string> = {
  client: "bg-teal-100 text-teal-900",
  past_client: "bg-stone-800 text-stone-50",
  proposal: "bg-amber-100 text-amber-900",
  lead: "bg-stone-200 text-stone-800",
};

const CLIENT_STAGE_LABELS: Record<ClientStage, string> = {
  client: "Client",
  past_client: "Past client",
  proposal: "Proposal",
  lead: "Lead",
};

/**
 * Derive whether a contact is an active/past booked Client or a Lead/Proposal
 * based on their associated jobs.
 */
export function deriveClientStage(
  clientJobs: readonly { status: string }[],
): ClientStage {
  if (clientJobs.some((j) => j.status === "booked")) return "client";
  if (clientJobs.some((j) => j.status === "completed")) return "past_client";
  if (
    clientJobs.some(
      (j) => j.status === "proposal" || j.status === "contract_signed",
    )
  ) {
    return "proposal";
  }
  return "lead";
}

export function isClientStage(stage: ClientStage): boolean {
  return stage === "client" || stage === "past_client";
}

export function clientStageClass(stage: ClientStage): string {
  return CLIENT_STAGE_STYLES[stage];
}

export function clientStageLabel(stage: ClientStage): string {
  return CLIENT_STAGE_LABELS[stage];
}

export async function listClientsForWorkspace(db: Db, workspaceId: string) {
  const rows = await db.query.clients.findMany({
    where: eq(clients.workspaceId, workspaceId),
    with: {
      jobs: {
        columns: {
          id: true,
          title: true,
          status: true,
          eventDate: true,
          packageTotalCents: true,
        },
        with: {
          payments: {
            columns: {
              status: true,
              amountCents: true,
            },
          },
        },
        orderBy: [desc(jobs.eventDate)],
      },
    },
    orderBy: [desc(clients.updatedAt), desc(clients.createdAt)],
  });

  const now = new Date();

  return rows.map((client) => {
    const stage = deriveClientStage(client.jobs);
    const activeJobs = client.jobs.filter((j) => j.status !== "cancelled");

    const upcomingJobs = activeJobs
      .filter((j) => j.eventDate >= now)
      .sort((a, b) => a.eventDate.getTime() - b.eventDate.getTime());

    const nextOrLatestJob = upcomingJobs[0] ?? activeJobs[0] ?? client.jobs[0] ?? null;

    const totalPaidCents = activeJobs.reduce(
      (sum, j) => sum + amountPaid(j.payments),
      0,
    );
    const totalBalanceCents = activeJobs.reduce(
      (sum, j) => sum + balanceDueCents(j.packageTotalCents, j.payments),
      0,
    );

    return {
      ...client,
      stage,
      isClient: isClientStage(stage),
      jobCount: client.jobs.length,
      nextOrLatestJob,
      totalPaidCents,
      totalBalanceCents,
    };
  });
}

export async function getClientForWorkspace(
  db: Db,
  workspaceId: string,
  clientId: string,
) {
  const client = await db.query.clients.findFirst({
    where: and(eq(clients.id, clientId), eq(clients.workspaceId, workspaceId)),
    with: {
      jobs: {
        with: {
          package: true,
          payments: true,
        },
        orderBy: [desc(jobs.eventDate)],
      },
    },
  });

  if (!client) return null;

  const jobIds = client.jobs.map((j) => j.id);
  const recentEmails =
    jobIds.length > 0
      ? await db.query.emailLog.findMany({
          where: and(
            eq(emailLog.workspaceId, workspaceId),
            inArray(emailLog.jobId, jobIds),
          ),
          orderBy: [desc(emailLog.sentAt)],
          limit: 10,
        })
      : [];

  const stage = deriveClientStage(client.jobs);
  const activeJobs = client.jobs.filter((j) => j.status !== "cancelled");
  const totalPaidCents = activeJobs.reduce(
    (sum, j) => sum + amountPaid(j.payments),
    0,
  );
  const totalBalanceCents = activeJobs.reduce(
    (sum, j) => sum + balanceDueCents(j.packageTotalCents, j.payments),
    0,
  );

  return {
    ...client,
    stage,
    isClient: isClientStage(stage),
    totalPaidCents,
    totalBalanceCents,
    recentEmails,
  };
}

export function matchesClientSearch(
  client: {
    name: string;
    email: string;
    phone: string | null;
    secondaryName: string | null;
    secondaryEmail: string | null;
    notes: string | null;
  },
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const fields = [
    client.name,
    client.email,
    client.phone ?? "",
    client.secondaryName ?? "",
    client.secondaryEmail ?? "",
    client.notes ?? "",
  ];
  return fields.some((field) => field.toLowerCase().includes(q));
}
