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
  type TaxCategory,
} from "../db/schema";
import { createClientToken, createId } from "./id";
import { formatCents } from "./money";
import { planPayments } from "./payments-schedule";
import {
  canClientEditProposalSelection,
  describePaymentTerms,
  renderProposalContract,
} from "./proposals";
import { buildStudioMergeVars } from "./studio";
import {
  calculateJobTax,
  resolveBaseTaxSnapshot,
  resolveJobTotals,
  type JobTaxSelectionInput,
  type WorkspaceTaxConfig,
} from "./tax";
import { renderContractTemplate } from "./workspace";

export type ProposalItemTaxOverride = {
  taxCategory?: TaxCategory;
  taxRateOverrideMilliPct?: number | null;
};

export type CreateJobInput = {
  workspaceId: string;
  packageId: string;
  /** Optional existing client id in this workspace to attach the job to */
  existingClientId?: string;
  /**
   * When true (e.g. unauthenticated public booking forms), never overwrite an
   * existing client's stored name, email, or phone number.
   */
  preserveExistingClient?: boolean;
  clientName: string;
  clientEmail: string;
  secondaryName?: string;
  secondaryEmail?: string;
  phone?: string;
  eventDate: Date;
  title?: string;
  notes?: string;
  /** Override package default pre-tax subtotal (cents) */
  packageTotalCents?: number;
  /** Optional job-level tax rule override (default / preset / exempt / custom) */
  taxSelection?: JobTaxSelectionInput;
  /** Optional product-level tax category override for this fixed package order */
  itemTaxCategoryOverride?: TaxCategory | null;
  /** Optional product-level custom rate override (milli-percent); null clears package override */
  itemTaxRateOverrideMilliPct?: number | null;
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
  /** Optional job-level tax rule override (default / preset / exempt / custom) */
  taxSelection?: JobTaxSelectionInput;
  /** Optional per-product tax overrides keyed by option/addon id */
  itemTaxOverrides?: Record<string, ProposalItemTaxOverride>;
};

async function upsertJobClient(
  db: Db,
  input: {
    workspaceId: string;
    existingClientId?: string;
    preserveExistingClient?: boolean;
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
    if (input.preserveExistingClient) {
      // Never allow unauthenticated public forms to overwrite an existing client's record.
      return existingClient.id;
    }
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

  const subtotalCents = input.packageTotalCents ?? pkg.priceCents;
  const schedule = pkg.paymentSchedule as PaymentSchedule;
  const automations = pkg.automations as PackageAutomations;
  const jobId = createId();
  const clientToken = createClientToken();
  const title =
    input.title?.trim() ||
    `${pkg.name} — ${input.clientName}`;

  const baseTax = resolveBaseTaxSnapshot(workspace, {
    defaultPresetId: pkg.taxPresetId,
    selection: input.taxSelection,
  });
  const lineTaxCategory = input.itemTaxCategoryOverride ?? pkg.taxCategory ?? "service";
  const lineTaxRateOverride =
    input.itemTaxRateOverrideMilliPct !== undefined
      ? input.itemTaxRateOverrideMilliPct
      : pkg.taxRateOverrideMilliPct;

  const taxCalc = calculateJobTax(baseTax, [
    {
      id: pkg.id,
      name: pkg.name,
      kind: "package",
      subtotalCents,
      taxCategory: lineTaxCategory,
      taxRateOverrideMilliPct: lineTaxRateOverride,
    },
  ]);

  const contractTemplate =
    pkg.contractBody || workspace.defaultContractBody || "Photography Agreement";

  const contractBody = renderContractTemplate(contractTemplate, {
    ...buildStudioMergeVars(workspace),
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
    subtotal: formatCents(taxCalc.subtotalCents),
    taxLabel: taxCalc.snapshot.label,
    taxAmount: formatCents(taxCalc.taxCents),
    packageTotal: formatCents(taxCalc.totalCents),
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
    subtotalCents: taxCalc.subtotalCents,
    taxCents: taxCalc.taxCents,
    packageTotalCents: taxCalc.totalCents,
    taxSnapshot: taxCalc.snapshot,
    paymentSchedule: schedule,
    automations,
    clientToken,
    contractBody,
    notes: input.notes,
  });

  const planned = planPayments(taxCalc.totalCents, schedule, input.eventDate, {
    subtotalCents: taxCalc.subtotalCents,
    taxCents: taxCalc.taxCents,
  });
  if (planned.length) {
    await db.insert(payments).values(
      planned.map((p) => ({
        id: createId(),
        workspaceId: input.workspaceId,
        jobId,
        kind: p.kind,
        status: "pending" as const,
        amountCents: p.amountCents,
        subtotalCents: p.subtotalCents,
        taxCents: p.taxCents,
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

  const baseTax = resolveBaseTaxSnapshot(workspace, {
    defaultPresetId: template.taxPresetId,
    selection: input.taxSelection,
  });

  const overrides = input.itemTaxOverrides ?? {};
  const snapshotOptions = template.options.map((opt) => {
    const ov = overrides[opt.id];
    if (!ov) return opt;
    return {
      ...opt,
      ...(ov.taxCategory ? { taxCategory: ov.taxCategory } : {}),
      ...(ov.taxRateOverrideMilliPct !== undefined
        ? { taxRateOverrideMilliPct: ov.taxRateOverrideMilliPct }
        : {}),
    };
  });
  const snapshotAddons = template.addons.map((addon) => {
    const ov = overrides[addon.id];
    if (!ov) return addon;
    return {
      ...addon,
      ...(ov.taxCategory ? { taxCategory: ov.taxCategory } : {}),
      ...(ov.taxRateOverrideMilliPct !== undefined
        ? { taxRateOverrideMilliPct: ov.taxRateOverrideMilliPct }
        : {}),
    };
  });

  const snapshot: ProposalSnapshot = {
    templateName: template.name,
    intro: template.intro ?? null,
    packageSectionTitle: template.packageSectionTitle,
    addonsSectionTitle: template.addonsSectionTitle,
    options: snapshotOptions,
    addons: snapshotAddons,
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
    subtotalCents: 0,
    taxCents: 0,
    packageTotalCents: 0,
    taxSnapshot: baseTax,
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
  const chosenAddons: {
    id: string;
    name: string;
    priceCents: number;
    taxCategory?: TaxCategory;
    taxRateOverrideMilliPct?: number | null;
  }[] = [];

  for (const addonId of uniqueAddonIds) {
    const addon = addonById.get(addonId);
    if (!addon) {
      return { ok: false, reason: "invalid_addon" };
    }
    chosenAddons.push({
      id: addon.id,
      name: addon.name,
      priceCents: addon.priceCents,
      ...(addon.taxCategory ? { taxCategory: addon.taxCategory } : {}),
      ...(addon.taxRateOverrideMilliPct != null
        ? { taxRateOverrideMilliPct: addon.taxRateOverrideMilliPct }
        : {}),
    });
  }

  const baseTax = job.taxSnapshot ?? resolveBaseTaxSnapshot(job.workspace);
  const taxCalc = calculateJobTax(baseTax, [
    {
      id: chosenOption.id,
      name: chosenOption.name,
      kind: "package",
      subtotalCents: chosenOption.priceCents,
      taxCategory: chosenOption.taxCategory,
      taxRateOverrideMilliPct: chosenOption.taxRateOverrideMilliPct,
    },
    ...chosenAddons.map((addon) => ({
      id: addon.id,
      name: addon.name,
      kind: "addon" as const,
      subtotalCents: addon.priceCents,
      taxCategory: addon.taxCategory,
      taxRateOverrideMilliPct: addon.taxRateOverrideMilliPct,
    })),
  ]);

  const totalCents = taxCalc.totalCents;

  const selection: ProposalSelection = {
    packageOptionId: chosenOption.id,
    packageName: chosenOption.name,
    packagePriceCents: chosenOption.priceCents,
    ...(chosenOption.taxCategory
      ? { packageTaxCategory: chosenOption.taxCategory }
      : {}),
    ...(chosenOption.taxRateOverrideMilliPct != null
      ? { packageTaxRateOverrideMilliPct: chosenOption.taxRateOverrideMilliPct }
      : {}),
    addons: chosenAddons,
    confirmedAt: new Date().toISOString(),
  };

  const contractTemplate =
    snapshot.contractTemplate ||
    job.workspace.defaultContractBody ||
    "Photography Agreement";

  const contractBody = renderProposalContract({
    template: contractTemplate,
    studio: job.workspace,
    clientName: job.client.name,
    eventDate: job.eventDate,
    timezone: job.workspace.timezone,
    packageName: chosenOption.name,
    addons: chosenAddons,
    subtotalCents: taxCalc.subtotalCents,
    taxCents: taxCalc.taxCents,
    taxLabel: taxCalc.snapshot.label,
    totalCents,
    schedule: job.paymentSchedule,
  });

  const now = new Date();
  await db
    .update(jobs)
    .set({
      proposalSelection: selection,
      subtotalCents: taxCalc.subtotalCents,
      taxCents: taxCalc.taxCents,
      packageTotalCents: totalCents,
      taxSnapshot: taxCalc.snapshot,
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

  const planned = planPayments(totalCents, job.paymentSchedule, job.eventDate, {
    subtotalCents: taxCalc.subtotalCents,
    taxCents: taxCalc.taxCents,
  });
  if (planned.length) {
    await db.insert(payments).values(
      planned.map((p) => ({
        id: createId(),
        workspaceId: job.workspaceId,
        jobId: job.id,
        kind: p.kind,
        status: "pending" as const,
        amountCents: p.amountCents,
        subtotalCents: p.subtotalCents,
        taxCents: p.taxCents,
        dueAt: p.dueAt,
      })),
    );
  }

  return { ok: true, selection, totalCents };
}

export async function updateJobTax(
  db: Db,
  params: {
    job: NonNullable<Awaited<ReturnType<typeof getJobForWorkspace>>>;
    workspace: WorkspaceTaxConfig & {
      id: string;
      name: string;
      businessName?: string | null;
      legalName?: string | null;
      photographerName?: string | null;
      contactEmail?: string | null;
      contactPhone?: string | null;
      websiteUrl?: string | null;
      studioAddress?: string | null;
      instagramHandle?: string | null;
      timezone: string;
      defaultContractBody?: string | null;
    };
    taxSelection: JobTaxSelectionInput;
    /** Optional fixed-package product override */
    itemTaxCategoryOverride?: TaxCategory | null;
    itemTaxRateOverrideMilliPct?: number | null;
  },
): Promise<{ ok: true } | { ok: false; reason: "payments_completed" }> {
  const { job, workspace, taxSelection } = params;
  if (job.payments.some((p) => p.status === "completed")) {
    return { ok: false, reason: "payments_completed" };
  }

  const defaultPresetId =
    job.package?.taxPresetId ?? job.proposalTemplate?.taxPresetId ?? null;
  const baseTax = resolveBaseTaxSnapshot(workspace, {
    defaultPresetId,
    selection: taxSelection,
  });

  const now = new Date();

  // Case 1: Interactive proposal awaiting client selection — update tax snapshot only.
  if (job.proposalSnapshot && !job.proposalSelection) {
    await db
      .update(jobs)
      .set({
        taxSnapshot: baseTax,
        updatedAt: now,
      })
      .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));
    return { ok: true };
  }

  // Case 2: Confirmed proposal selection or fixed package job.
  let taxCalc;
  let nextContractBody = job.contractBody;

  if (job.proposalSelection) {
    const sel = job.proposalSelection;
    taxCalc = calculateJobTax(baseTax, [
      {
        id: sel.packageOptionId,
        name: sel.packageName,
        kind: "package",
        subtotalCents: sel.packagePriceCents,
        taxCategory: sel.packageTaxCategory,
        taxRateOverrideMilliPct: sel.packageTaxRateOverrideMilliPct,
      },
      ...sel.addons.map((addon) => ({
        id: addon.id,
        name: addon.name,
        kind: "addon" as const,
        subtotalCents: addon.priceCents,
        taxCategory: addon.taxCategory,
        taxRateOverrideMilliPct: addon.taxRateOverrideMilliPct,
      })),
    ]);

    if (!job.clientSignedAt && job.proposalSnapshot) {
      const contractTemplate =
        job.proposalSnapshot.contractTemplate ||
        workspace.defaultContractBody ||
        "Photography Agreement";
      nextContractBody = renderProposalContract({
        template: contractTemplate,
        studio: workspace,
        clientName: job.client.name,
        eventDate: job.eventDate,
        timezone: workspace.timezone,
        packageName: sel.packageName,
        addons: sel.addons,
        subtotalCents: taxCalc.subtotalCents,
        taxCents: taxCalc.taxCents,
        taxLabel: taxCalc.snapshot.label,
        totalCents: taxCalc.totalCents,
        schedule: job.paymentSchedule,
      });
    }
  } else {
    const currentTotals = resolveJobTotals(job);
    const existingLine = currentTotals.lines[0];
    const lineCategory =
      params.itemTaxCategoryOverride ??
      existingLine?.taxCategory ??
      job.package?.taxCategory ??
      "service";
    const lineRateOverride =
      params.itemTaxRateOverrideMilliPct !== undefined
        ? params.itemTaxRateOverrideMilliPct
        : existingLine?.isOverride
          ? existingLine.appliedRateMilliPct
          : job.package?.taxRateOverrideMilliPct;

    taxCalc = calculateJobTax(baseTax, [
      {
        id: job.package?.id,
        name: existingLine?.name ?? job.package?.name ?? job.title,
        kind: "package",
        subtotalCents: currentTotals.subtotalCents,
        taxCategory: lineCategory,
        taxRateOverrideMilliPct: lineRateOverride,
      },
    ]);

    if (!job.clientSignedAt) {
      const contractTemplate =
        job.package?.contractBody ||
        workspace.defaultContractBody ||
        "Photography Agreement";
      nextContractBody = renderContractTemplate(contractTemplate, {
        ...buildStudioMergeVars(workspace),
        clientName: job.client.name,
        eventDate: job.eventDate.toLocaleDateString("en-US", {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
          timeZone: workspace.timezone,
        }),
        packageName: job.package?.name ?? job.title,
        selectedAddons: "None",
        subtotal: formatCents(taxCalc.subtotalCents),
        taxLabel: taxCalc.snapshot.label,
        taxAmount: formatCents(taxCalc.taxCents),
        packageTotal: formatCents(taxCalc.totalCents),
        paymentTerms: describePaymentTerms(job.paymentSchedule),
      });
    }
  }

  await db
    .update(jobs)
    .set({
      subtotalCents: taxCalc.subtotalCents,
      taxCents: taxCalc.taxCents,
      packageTotalCents: taxCalc.totalCents,
      taxSnapshot: taxCalc.snapshot,
      contractBody: nextContractBody,
      ...(!job.clientSignedAt
        ? { signwellDocumentId: null, signwellStatus: null }
        : {}),
      updatedAt: now,
    })
    .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));

  await db
    .delete(payments)
    .where(and(eq(payments.jobId, job.id), ne(payments.status, "completed")));

  const planned = planPayments(
    taxCalc.totalCents,
    job.paymentSchedule,
    job.eventDate,
    {
      subtotalCents: taxCalc.subtotalCents,
      taxCents: taxCalc.taxCents,
    },
  );
  if (planned.length) {
    await db.insert(payments).values(
      planned.map((p) => ({
        id: createId(),
        workspaceId: job.workspaceId,
        jobId: job.id,
        kind: p.kind,
        status: "pending" as const,
        amountCents: p.amountCents,
        subtotalCents: p.subtotalCents,
        taxCents: p.taxCents,
        dueAt: p.dueAt,
      })),
    );
  }

  return { ok: true };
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

export type JobStatus = typeof jobs.$inferSelect.status;

export type JobDeletionRisk = {
  hasCompletedPayments: boolean;
  completedPaymentCount: number;
  paidCents: number;
  hasSignedContract: boolean;
  hasClientSignature: boolean;
  hasPhotographerSignature: boolean;
  hasSignwellDocument: boolean;
  requiresStrongConfirmation: boolean;
};

/**
 * Summarize whether deleting a job would destroy real payment or contract records.
 * Paid or signed jobs require explicit typed confirmation both in the UI and server-side.
 */
export function assessJobDeletionRisk(job: {
  clientSignedAt: Date | null;
  photographerSignedAt: Date | null;
  signwellDocumentId: string | null;
  payments: readonly { status: string; amountCents: number }[];
}): JobDeletionRisk {
  const completedPayments = job.payments.filter((p) => p.status === "completed");
  const paidCents = completedPayments.reduce((sum, p) => sum + p.amountCents, 0);
  const hasCompletedPayments = completedPayments.length > 0;
  const hasClientSignature = Boolean(job.clientSignedAt);
  const hasPhotographerSignature = Boolean(job.photographerSignedAt);
  const hasSignwellDocument = Boolean(job.signwellDocumentId);
  const hasSignedContract =
    hasClientSignature || hasPhotographerSignature || hasSignwellDocument;

  return {
    hasCompletedPayments,
    completedPaymentCount: completedPayments.length,
    paidCents,
    hasSignedContract,
    hasClientSignature,
    hasPhotographerSignature,
    hasSignwellDocument,
    requiresStrongConfirmation: hasCompletedPayments || hasSignedContract,
  };
}

/**
 * Derive the active status a completed or cancelled job should return to when reopened.
 * Mirrors booking-confirmation logic in complete-payment.ts.
 */
export function inferActiveJobStatus(job: {
  clientSignedAt: Date | null;
  payments: readonly { status: string; kind: string }[];
}): "booked" | "contract_signed" | "proposal" {
  const hasBookingPayment = job.payments.some(
    (p) =>
      p.status === "completed" &&
      (p.kind === "booking" || p.kind === "retainer"),
  );
  if (hasBookingPayment) return "booked";
  if (job.clientSignedAt) return "contract_signed";
  return "proposal";
}

export type JobListTab = "active" | "completed" | "cancelled" | "all";

export function isActiveJobStatus(status: string): boolean {
  return (
    status === "lead" ||
    status === "proposal" ||
    status === "contract_signed" ||
    status === "booked"
  );
}

export function filterJobsByTab<T extends { status: string }>(
  list: readonly T[],
  tab: JobListTab,
): T[] {
  if (tab === "all") return [...list];
  if (tab === "active") return list.filter((j) => isActiveJobStatus(j.status));
  return list.filter((j) => j.status === tab);
}

export type JobLifecycleTransitionResult =
  | { ok: true; nextStatus: JobStatus; changed: boolean }
  | { ok: false; error: "job_invalid_action" };

export function resolveJobStatusAction(
  job: {
    status: JobStatus;
    clientSignedAt: Date | null;
    payments: readonly { status: string; kind: string }[];
  },
  action: "complete" | "cancel" | "reopen",
): JobLifecycleTransitionResult {
  if (action === "complete") {
    if (job.status === "cancelled") {
      return { ok: false, error: "job_invalid_action" };
    }
    return {
      ok: true,
      nextStatus: "completed",
      changed: job.status !== "completed",
    };
  }

  if (action === "cancel") {
    return {
      ok: true,
      nextStatus: "cancelled",
      changed: job.status !== "cancelled",
    };
  }

  if (job.status !== "cancelled" && job.status !== "completed") {
    return { ok: false, error: "job_invalid_action" };
  }
  const nextStatus = inferActiveJobStatus(job);
  return { ok: true, nextStatus, changed: true };
}

export function isStrongDeleteConfirmed(
  risk: Pick<JobDeletionRisk, "requiresStrongConfirmation">,
  input: { confirmText: string; acknowledged: boolean },
): boolean {
  if (!risk.requiresStrongConfirmation) return true;
  return input.acknowledged && input.confirmText.trim().toUpperCase() === "DELETE";
}

/** Default days a client portal link remains active after a job is marked completed. */
export const DEFAULT_COMPLETED_PORTAL_EXPIRY_DAYS = 90;

/**
 * Compute the automatic portal expiration timestamp when a job is completed.
 * Preserves access for at least 90 days (or through `galleryExpiresAt` if later).
 */
export function computeCompletedPortalExpiry(
  job: { galleryExpiresAt?: Date | null },
  now = new Date(),
): Date {
  const defaultExpiry = new Date(
    now.getTime() + DEFAULT_COMPLETED_PORTAL_EXPIRY_DAYS * 86_400_000,
  );
  if (job.galleryExpiresAt && job.galleryExpiresAt.getTime() > defaultExpiry.getTime()) {
    return job.galleryExpiresAt;
  }
  return defaultExpiry;
}

/** Return true when a job's public client portal link has expired. */
export function isClientPortalExpired(
  job: { clientTokenExpiresAt?: Date | null },
  now = new Date(),
): boolean {
  if (!job.clientTokenExpiresAt) return false;
  return job.clientTokenExpiresAt.getTime() <= now.getTime();
}
