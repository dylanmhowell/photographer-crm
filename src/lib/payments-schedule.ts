import type { PackageAutomations, PaymentSchedule } from "../db/schema";

export type PlannedPayment = {
  kind: "booking" | "retainer" | "final";
  amountCents: number;
  subtotalCents: number;
  taxCents: number;
  /** null = due immediately at booking / on contract */
  dueAt: Date | null;
};

/** Resolve retainer + final (or pay-in-full) amounts from a package total (including any sales tax). */
export function planPayments(
  totalCents: number,
  schedule: PaymentSchedule,
  eventDate: Date,
  taxBreakdown?: { subtotalCents: number; taxCents: number },
): PlannedPayment[] {
  const jobTaxCents = Math.max(0, taxBreakdown?.taxCents ?? 0);
  const jobSubtotalCents =
    taxBreakdown != null ? taxBreakdown.subtotalCents : totalCents;

  if (schedule.mode === "pay_in_full") {
    return [
      {
        kind: "booking",
        amountCents: totalCents,
        subtotalCents: jobSubtotalCents,
        taxCents: jobTaxCents,
        dueAt: null,
      },
    ];
  }

  const retainerCents =
    schedule.retainerType === "fixed"
      ? Math.min(schedule.retainerValue, totalCents)
      : Math.round((totalCents * schedule.retainerValue) / 100);

  const finalCents = Math.max(totalCents - retainerCents, 0);
  if (finalCents === 0) {
    return [
      {
        kind: "retainer",
        amountCents: retainerCents,
        subtotalCents: jobSubtotalCents,
        taxCents: jobTaxCents,
        dueAt: null,
      },
    ];
  }

  const retainerTaxCents =
    totalCents > 0 && jobTaxCents > 0
      ? Math.min(
          retainerCents,
          Math.min(jobTaxCents, Math.round((retainerCents * jobTaxCents) / totalCents)),
        )
      : 0;
  const retainerSubtotalCents = retainerCents - retainerTaxCents;
  const finalTaxCents = jobTaxCents - retainerTaxCents;
  const finalSubtotalCents = finalCents - finalTaxCents;

  const dueAt = addDays(eventDate, -schedule.finalDueDaysBefore);

  return [
    {
      kind: "retainer",
      amountCents: retainerCents,
      subtotalCents: retainerSubtotalCents,
      taxCents: retainerTaxCents,
      dueAt: null,
    },
    {
      kind: "final",
      amountCents: finalCents,
      subtotalCents: finalSubtotalCents,
      taxCents: finalTaxCents,
      dueAt,
    },
  ];
}

export function amountPaid(payments: { status: string; amountCents: number }[]): number {
  return payments
    .filter((p) => p.status === "completed")
    .reduce((sum, p) => sum + p.amountCents, 0);
}

export function balanceDueCents(
  totalCents: number,
  payments: { status: string; amountCents: number }[],
): number {
  return Math.max(totalCents - amountPaid(payments), 0);
}

export function nextOpenPayment<T extends { status: string; kind: string }>(
  payments: T[],
): T | undefined {
  const order = ["booking", "retainer", "final"] as const;
  return order
    .map((kind) =>
      payments.find(
        (p) =>
          p.kind === kind &&
          p.status !== "completed" &&
          p.status !== "refunded",
      ),
    )
    .find(Boolean);
}

export function describeSchedule(schedule: PaymentSchedule): string {
  if (schedule.mode === "pay_in_full") {
    return "Payment in full on booking";
  }
  const retainer =
    schedule.retainerType === "fixed"
      ? `$${(schedule.retainerValue / 100).toFixed(0)} retainer`
      : `${schedule.retainerValue}% retainer`;
  return `${retainer}, balance due ${schedule.finalDueDaysBefore} days before`;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

export const DEFAULT_WEDDING_SCHEDULE: PaymentSchedule = {
  mode: "retainer_then_final",
  retainerType: "fixed",
  retainerValue: 150_000, // $1,500
  finalDueDaysBefore: 30,
};

export const DEFAULT_WEDDING_AUTOMATIONS: PackageAutomations = {
  questionnaireDaysBefore: 60,
  finalReminderDaysBeforeDue: 7,
};

export const DEFAULT_PORTRAIT_BASIC_SCHEDULE: PaymentSchedule = {
  mode: "pay_in_full",
};

export const DEFAULT_PORTRAIT_BASIC_AUTOMATIONS: PackageAutomations = {
  questionnaireDaysBefore: 14,
  finalReminderDaysBeforeDue: 7,
};

export const DEFAULT_EXTENDED_FAMILY_SCHEDULE: PaymentSchedule = {
  mode: "retainer_then_final",
  retainerType: "percent",
  retainerValue: 50,
  finalDueDaysBefore: 7,
};

export const DEFAULT_EXTENDED_FAMILY_AUTOMATIONS: PackageAutomations = {
  questionnaireDaysBefore: 14,
  finalReminderDaysBeforeDue: 7,
};

export const DEFAULT_CONTRACT = `Photography Agreement

This agreement is between {{legalName}} ("Photographer") and {{clientName}} ("Client") for photography services on {{eventDate}}.

Package: {{packageName}}
Total: {{packageTotal}}

Payment terms: {{paymentTerms}}

The Client agrees to the package and payment schedule above. A signed contract and required booking payment reserve the date.

{{legalName}}
{{photographerName}}
{{clientName}}
`;

export const DEFAULT_QUESTIONNAIRE = [
  { id: "arrival", label: "Preferred arrival / start time", type: "text" as const },
  { id: "location", label: "Primary location / address", type: "textarea" as const },
  { id: "must_have", label: "Must-have shots or moments", type: "textarea" as const },
  { id: "avoid", label: "Anything to avoid?", type: "textarea" as const },
  { id: "contacts", label: "Day-of contact name and phone", type: "text" as const },
];
