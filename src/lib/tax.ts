import type {
  JobTaxLineItem,
  JobTaxSnapshot,
  TaxCategory,
  TaxPreset,
  TaxReportBasis,
  TaxReportPeriod,
} from "../db/schema";

export const TAX_EXEMPT_PRESET_ID = "__exempt__";
export const TAX_CUSTOM_PRESET_ID = "__custom__";

export const MAX_TAX_RATE_MILLI_PCT = 100_000; // 100.000%

export type WorkspaceTaxConfig = {
  taxLabel?: string | null;
  defaultServiceTaxRateMilliPct?: number | null;
  defaultItemTaxRateMilliPct?: number | null;
  taxPresets?: TaxPreset[] | null;
  taxReportPeriod?: TaxReportPeriod | null;
  taxReportBasis?: TaxReportBasis | null;
};

export type JobTaxSelectionInput =
  | { mode: "default" }
  | { mode: "exempt"; jurisdiction?: string | null }
  | { mode: "preset"; presetId: string }
  | {
      mode: "custom";
      jurisdiction?: string | null;
      serviceRateMilliPct: number;
      itemRateMilliPct: number;
    };

export type TaxableLineInput = {
  id?: string;
  name: string;
  kind: "package" | "addon";
  subtotalCents: number;
  taxCategory?: TaxCategory | null;
  taxRateOverrideMilliPct?: number | null;
};

export type CalculatedTaxResult = {
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  lines: JobTaxLineItem[];
  snapshot: JobTaxSnapshot;
};

export function normalizeTaxLabel(label: string | null | undefined): string {
  const trimmed = (label ?? "").trim();
  return trimmed ? trimmed.slice(0, 40) : "Sales tax";
}

export function normalizeTaxCategory(
  raw: string | null | undefined,
): TaxCategory {
  if (raw === "item" || raw === "exempt" || raw === "service") {
    return raw;
  }
  return "service";
}

export function normalizeTaxReportPeriod(
  raw: string | null | undefined,
): TaxReportPeriod {
  if (raw === "monthly" || raw === "quarterly" || raw === "yearly") {
    return raw;
  }
  return "quarterly";
}

export function normalizeTaxReportBasis(
  raw: string | null | undefined,
): TaxReportBasis {
  if (raw === "payment_date" || raw === "event_date") {
    return raw;
  }
  return "event_date";
}

/** Parse a human percent input (e.g. "6", "8.25", "6.875") into integer milli-percent (6000, 8250, 6875). */
export function parseTaxRatePercent(raw: string): number | null {
  const trimmed = raw.trim().replace(/%$/, "").trim();
  if (!trimmed) return null;
  if (!/^\d+(?:\.\d{1,3})?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 100) return null;
  const milli = Math.round(num * 1000);
  if (milli < 0 || milli > MAX_TAX_RATE_MILLI_PCT) return null;
  return milli;
}

/** Parse an optional percent input: blank returns null, invalid returns undefined. */
export function parseOptionalTaxRatePercent(
  raw: string | null | undefined,
): number | null | undefined {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const parsed = parseTaxRatePercent(trimmed);
  return parsed === null ? undefined : parsed;
}

/** Format milli-percent for display (e.g. 6000 -> "6%", 8250 -> "8.25%", 6875 -> "6.875%"). */
export function formatTaxRate(rateMilliPct: number | null | undefined): string {
  const safe = Math.max(0, Math.round(rateMilliPct ?? 0));
  if (safe === 0) return "0%";
  const pct = (safe / 1000).toFixed(3).replace(/\.?0+$/, "");
  return `${pct}%`;
}

/** Format milli-percent as a plain numeric string for form inputs (e.g. 6000 -> "6", 8250 -> "8.25"). */
export function formatTaxRateInput(
  rateMilliPct: number | null | undefined,
): string {
  if (rateMilliPct == null) return "";
  const safe = Math.max(0, Math.round(rateMilliPct));
  return (safe / 1000).toFixed(3).replace(/\.?0+$/, "");
}

export function taxCategoryLabel(category: TaxCategory | null | undefined): string {
  switch (normalizeTaxCategory(category)) {
    case "item":
      return "Item / deliverable";
    case "exempt":
      return "Tax-exempt";
    default:
      return "Service";
  }
}

export function findTaxPreset(
  workspace: WorkspaceTaxConfig,
  presetId: string | null | undefined,
): TaxPreset | null {
  if (!presetId) return null;
  return (workspace.taxPresets ?? []).find((p) => p.id === presetId) ?? null;
}

/** Resolve a job's base tax configuration (rates + label + jurisdiction) before applying line items. */
export function resolveBaseTaxSnapshot(
  workspace: WorkspaceTaxConfig,
  opts: {
    defaultPresetId?: string | null;
    selection?: JobTaxSelectionInput | null;
  } = {},
): JobTaxSnapshot {
  const label = normalizeTaxLabel(workspace.taxLabel);
  const defaultService = Math.max(
    0,
    Math.round(workspace.defaultServiceTaxRateMilliPct ?? 0),
  );
  const defaultItem = Math.max(
    0,
    Math.round(workspace.defaultItemTaxRateMilliPct ?? 0),
  );

  const selection = opts.selection;

  if (selection?.mode === "exempt") {
    return {
      label,
      jurisdiction: selection.jurisdiction?.trim() || "Tax-exempt",
      presetId: TAX_EXEMPT_PRESET_ID,
      exempt: true,
      serviceRateMilliPct: 0,
      itemRateMilliPct: 0,
    };
  }

  if (selection?.mode === "custom") {
    return {
      label,
      jurisdiction: selection.jurisdiction?.trim() || null,
      presetId: null,
      exempt: false,
      serviceRateMilliPct: Math.max(0, Math.round(selection.serviceRateMilliPct)),
      itemRateMilliPct: Math.max(0, Math.round(selection.itemRateMilliPct)),
    };
  }

  if (selection?.mode === "preset") {
    if (selection.presetId === TAX_EXEMPT_PRESET_ID) {
      return {
        label,
        jurisdiction: "Tax-exempt",
        presetId: TAX_EXEMPT_PRESET_ID,
        exempt: true,
        serviceRateMilliPct: 0,
        itemRateMilliPct: 0,
      };
    }
    const preset = findTaxPreset(workspace, selection.presetId);
    if (preset) {
      const isZero =
        preset.serviceRateMilliPct === 0 && preset.itemRateMilliPct === 0;
      return {
        label,
        jurisdiction: preset.name,
        presetId: preset.id,
        exempt: isZero,
        serviceRateMilliPct: preset.serviceRateMilliPct,
        itemRateMilliPct: preset.itemRateMilliPct,
      };
    }
  }

  // Fallback to package/template default preset if configured.
  if (opts.defaultPresetId === TAX_EXEMPT_PRESET_ID) {
    return {
      label,
      jurisdiction: "Tax-exempt",
      presetId: TAX_EXEMPT_PRESET_ID,
      exempt: true,
      serviceRateMilliPct: 0,
      itemRateMilliPct: 0,
    };
  }

  if (opts.defaultPresetId) {
    const preset = findTaxPreset(workspace, opts.defaultPresetId);
    if (preset) {
      const isZero =
        preset.serviceRateMilliPct === 0 && preset.itemRateMilliPct === 0;
      return {
        label,
        jurisdiction: preset.name,
        presetId: preset.id,
        exempt: isZero,
        serviceRateMilliPct: preset.serviceRateMilliPct,
        itemRateMilliPct: preset.itemRateMilliPct,
      };
    }
  }

  return {
    label,
    jurisdiction: null,
    presetId: null,
    exempt: false,
    serviceRateMilliPct: defaultService,
    itemRateMilliPct: defaultItem,
  };
}

/** Calculate tax in cents for a single line subtotal and rate in milli-percent. */
export function computeLineTaxCents(
  subtotalCents: number,
  rateMilliPct: number,
): number {
  if (subtotalCents <= 0 || rateMilliPct <= 0) return 0;
  return Math.round((subtotalCents * rateMilliPct) / 100_000);
}

/** Compute effective rate for one line item under a given job tax snapshot. */
export function resolveLineRateMilliPct(
  base: Pick<JobTaxSnapshot, "exempt" | "serviceRateMilliPct" | "itemRateMilliPct">,
  line: Pick<TaxableLineInput, "taxCategory" | "taxRateOverrideMilliPct">,
): { rateMilliPct: number; isOverride: boolean; category: TaxCategory } {
  const category = normalizeTaxCategory(line.taxCategory);

  // Job-level exempt flag overrides every item (e.g. delivering to Oregon).
  if (base.exempt) {
    return { rateMilliPct: 0, isOverride: false, category };
  }

  if (
    typeof line.taxRateOverrideMilliPct === "number" &&
    Number.isFinite(line.taxRateOverrideMilliPct) &&
    line.taxRateOverrideMilliPct >= 0
  ) {
    return {
      rateMilliPct: Math.min(
        MAX_TAX_RATE_MILLI_PCT,
        Math.round(line.taxRateOverrideMilliPct),
      ),
      isOverride: true,
      category,
    };
  }

  if (category === "exempt") {
    return { rateMilliPct: 0, isOverride: false, category };
  }
  if (category === "item") {
    return { rateMilliPct: base.itemRateMilliPct, isOverride: false, category };
  }
  return { rateMilliPct: base.serviceRateMilliPct, isOverride: false, category };
}

/** Calculate subtotal, per-line tax, total tax, and grand total for a set of line items. */
export function calculateJobTax(
  base: JobTaxSnapshot,
  items: TaxableLineInput[],
): CalculatedTaxResult {
  let subtotalCents = 0;
  let taxCents = 0;
  const lines: JobTaxLineItem[] = [];

  for (const item of items) {
    const lineSubtotal = Math.max(0, Math.round(item.subtotalCents));
    const resolved = resolveLineRateMilliPct(base, item);
    const lineTax = computeLineTaxCents(lineSubtotal, resolved.rateMilliPct);

    subtotalCents += lineSubtotal;
    taxCents += lineTax;
    lines.push({
      ...(item.id ? { id: item.id } : {}),
      name: item.name,
      kind: item.kind,
      subtotalCents: lineSubtotal,
      taxCategory: resolved.category,
      appliedRateMilliPct: resolved.rateMilliPct,
      taxCents: lineTax,
      ...(resolved.isOverride ? { isOverride: true } : {}),
    });
  }

  const totalCents = subtotalCents + taxCents;
  return {
    subtotalCents,
    taxCents,
    totalCents,
    lines,
    snapshot: {
      label: base.label,
      jurisdiction: base.jurisdiction,
      presetId: base.presetId,
      exempt: base.exempt,
      serviceRateMilliPct: base.serviceRateMilliPct,
      itemRateMilliPct: base.itemRateMilliPct,
      lines,
    },
  };
}

/** Backward-compatible helper that safely resolves subtotal, tax, and grand total for legacy & new jobs. */
export function resolveJobTotals(job: {
  packageTotalCents: number;
  subtotalCents?: number | null;
  taxCents?: number | null;
  taxSnapshot?: JobTaxSnapshot | null;
}): {
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  taxLabel: string;
  jurisdiction: string | null;
  isExempt: boolean;
  lines: JobTaxLineItem[];
} {
  const totalCents = job.packageTotalCents;
  const taxCents = Math.max(0, job.taxCents ?? 0);
  const storedSubtotal = job.subtotalCents ?? 0;
  // Legacy rows created before sales tax have subtotalCents=0, taxCents=0, packageTotalCents>0.
  const subtotalCents =
    storedSubtotal === 0 && taxCents === 0 && totalCents > 0
      ? totalCents
      : storedSubtotal;

  return {
    subtotalCents,
    taxCents,
    totalCents,
    taxLabel: normalizeTaxLabel(job.taxSnapshot?.label),
    jurisdiction: job.taxSnapshot?.jurisdiction ?? null,
    isExempt: Boolean(job.taxSnapshot?.exempt),
    lines: job.taxSnapshot?.lines ?? [],
  };
}

/** Backward-compatible helper that resolves subtotal + tax for a single payment row. */
export function resolvePaymentAmounts(payment: {
  amountCents: number;
  subtotalCents?: number | null;
  taxCents?: number | null;
}): { subtotalCents: number; taxCents: number; amountCents: number } {
  const amountCents = payment.amountCents;
  const taxCents = Math.max(0, payment.taxCents ?? 0);
  const storedSubtotal = payment.subtotalCents ?? 0;
  if (storedSubtotal === 0 && taxCents === 0 && amountCents > 0) {
    return { subtotalCents: amountCents, taxCents: 0, amountCents };
  }
  return { subtotalCents: storedSubtotal, taxCents, amountCents };
}

/** Format a concise human-readable summary of a job or preset tax rule (e.g. "Idaho · 6%" or "Service 0% / Item 6%"). */
export function describeTaxRates(opts: {
  serviceRateMilliPct: number;
  itemRateMilliPct: number;
  jurisdiction?: string | null;
  exempt?: boolean;
}): string {
  if (opts.exempt) {
    return opts.jurisdiction && opts.jurisdiction !== "Tax-exempt"
      ? `${opts.jurisdiction} · Tax-exempt (0%)`
      : "Tax-exempt (0%)";
  }
  const rateSummary =
    opts.serviceRateMilliPct === opts.itemRateMilliPct
      ? formatTaxRate(opts.serviceRateMilliPct)
      : `Service ${formatTaxRate(opts.serviceRateMilliPct)} / Item ${formatTaxRate(opts.itemRateMilliPct)}`;
  return opts.jurisdiction ? `${opts.jurisdiction} · ${rateSummary}` : rateSummary;
}

/** Describe the applied tax summary for a specific job's invoice/receipt line (e.g. "Sales tax (Idaho · 6%)"). */
export function formatJobTaxLineLabel(job: {
  taxCents?: number | null;
  taxSnapshot?: JobTaxSnapshot | null;
}): string {
  const snap = job.taxSnapshot;
  const label = normalizeTaxLabel(snap?.label);
  if (!snap) return label;
  if (snap.exempt) {
    return snap.jurisdiction && snap.jurisdiction !== "Tax-exempt"
      ? `${label} (${snap.jurisdiction} · Exempt)`
      : `${label} (Exempt)`;
  }
  const lines = snap.lines ?? [];
  const distinctRates = Array.from(
    new Set(lines.filter((l) => l.appliedRateMilliPct > 0).map((l) => l.appliedRateMilliPct)),
  );
  const parts: string[] = [];
  if (snap.jurisdiction) parts.push(snap.jurisdiction);
  if (distinctRates.length === 1) {
    parts.push(formatTaxRate(distinctRates[0]));
  } else if (distinctRates.length > 1) {
    parts.push("mixed rates");
  } else if ((job.taxCents ?? 0) === 0) {
    parts.push("0%");
  }
  return parts.length > 0 ? `${label} (${parts.join(" · ")})` : label;
}

/** Parse job-level tax override fields from a FormData submission. */
export function parseJobTaxSelectionFromForm(form: FormData):
  | { ok: true; selection: JobTaxSelectionInput }
  | { ok: false; errorCode: "invalid_tax_rate" } {
  const mode = String(form.get("taxMode") ?? "default").trim();
  const jurisdiction =
    String(form.get("taxJurisdiction") ?? "").trim().slice(0, 80) || null;

  if (!mode || mode === "default") {
    return { ok: true, selection: { mode: "default" } };
  }
  if (mode === "exempt" || mode === TAX_EXEMPT_PRESET_ID) {
    return { ok: true, selection: { mode: "exempt", jurisdiction } };
  }
  if (mode === "custom" || mode === TAX_CUSTOM_PRESET_ID) {
    const serviceRate = parseTaxRatePercent(
      String(form.get("customServiceTaxRate") ?? "0"),
    );
    const itemRate = parseTaxRatePercent(
      String(form.get("customItemTaxRate") ?? "0"),
    );
    if (serviceRate === null || itemRate === null) {
      return { ok: false, errorCode: "invalid_tax_rate" };
    }
    return {
      ok: true,
      selection: {
        mode: "custom",
        jurisdiction,
        serviceRateMilliPct: serviceRate,
        itemRateMilliPct: itemRate,
      },
    };
  }
  if (mode.startsWith("preset:")) {
    const presetId = mode.slice("preset:".length).trim();
    if (presetId) {
      return { ok: true, selection: { mode: "preset", presetId } };
    }
  }
  return { ok: true, selection: { mode: "default" } };
}

// --- Sales Tax Reporting ---

export type TaxReportJobInput = {
  id: string;
  title: string;
  clientName: string;
  status: string;
  eventDate: Date;
  packageTotalCents: number;
  subtotalCents: number;
  taxCents: number;
  taxSnapshot: JobTaxSnapshot | null;
  payments: {
    id: string;
    kind: string;
    status: string;
    amountCents: number;
    subtotalCents: number;
    taxCents: number;
    paidAt: Date | null;
    updatedAt: Date;
  }[];
};

export type TaxReportRow = {
  date: Date;
  jobId: string;
  jobTitle: string;
  clientName: string;
  paymentKind?: string;
  jurisdiction: string;
  taxableSalesCents: number;
  exemptSalesCents: number;
  taxCents: number;
  grossCents: number;
};

export type TaxReportPeriodBucket = {
  key: string;
  label: string;
  count: number;
  taxableSalesCents: number;
  exemptSalesCents: number;
  taxCents: number;
  grossCents: number;
};

export type TaxReportJurisdictionBucket = {
  jurisdiction: string;
  count: number;
  taxableSalesCents: number;
  exemptSalesCents: number;
  taxCents: number;
  grossCents: number;
};

export type SalesTaxReportResult = {
  year: number;
  period: TaxReportPeriod;
  basis: TaxReportBasis;
  availableYears: number[];
  totals: {
    count: number;
    taxableSalesCents: number;
    exemptSalesCents: number;
    taxCents: number;
    grossCents: number;
  };
  periods: TaxReportPeriodBucket[];
  jurisdictions: TaxReportJurisdictionBucket[];
  rows: TaxReportRow[];
};

function getDatePartsInTimezone(
  date: Date,
  timezone: string,
): { year: number; month: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).formatToParts(date);
    const year = Number(parts.find((p) => p.type === "year")?.value);
    const month = Number(parts.find((p) => p.type === "month")?.value);
    const day = Number(parts.find((p) => p.type === "day")?.value);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return { year, month, day };
    }
  } catch {
    // Fallback to UTC if timezone is invalid.
  }
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function splitJobTaxableAndExempt(job: TaxReportJobInput): {
  taxableCents: number;
  exemptCents: number;
  subtotalCents: number;
  taxCents: number;
  grossCents: number;
} {
  const totals = resolveJobTotals(job);
  if (totals.lines.length > 0) {
    let taxable = 0;
    let exempt = 0;
    for (const line of totals.lines) {
      if (line.appliedRateMilliPct > 0) {
        taxable += line.subtotalCents;
      } else {
        exempt += line.subtotalCents;
      }
    }
    return {
      taxableCents: taxable,
      exemptCents: exempt,
      subtotalCents: totals.subtotalCents,
      taxCents: totals.taxCents,
      grossCents: totals.totalCents,
    };
  }
  if (totals.taxCents > 0) {
    return {
      taxableCents: totals.subtotalCents,
      exemptCents: 0,
      subtotalCents: totals.subtotalCents,
      taxCents: totals.taxCents,
      grossCents: totals.totalCents,
    };
  }
  return {
    taxableCents: 0,
    exemptCents: totals.subtotalCents,
    subtotalCents: totals.subtotalCents,
    taxCents: 0,
    grossCents: totals.totalCents,
  };
}

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function buildSalesTaxReport(opts: {
  jobs: TaxReportJobInput[];
  period: TaxReportPeriod;
  basis: TaxReportBasis;
  year: number;
  timezone: string;
}): SalesTaxReportResult {
  const { jobs, period, basis, year, timezone } = opts;
  const yearSet = new Set<number>([year]);
  const allRows: { row: TaxReportRow; rowYear: number; rowMonth: number }[] = [];

  for (const job of jobs) {
    if (job.status === "cancelled") continue;

    const jurisdiction =
      job.taxSnapshot?.jurisdiction?.trim() ||
      (job.taxSnapshot?.exempt ? "Tax-exempt" : "Default");
    const split = splitJobTaxableAndExempt(job);

    if (basis === "event_date") {
      // Include booked & completed jobs (and any job with at least one completed payment).
      const hasPaid = job.payments.some((p) => p.status === "completed");
      if (job.status !== "booked" && job.status !== "completed" && !hasPaid) {
        continue;
      }
      if (split.grossCents <= 0) continue;

      const parts = getDatePartsInTimezone(job.eventDate, timezone);
      yearSet.add(parts.year);
      allRows.push({
        rowYear: parts.year,
        rowMonth: parts.month,
        row: {
          date: job.eventDate,
          jobId: job.id,
          jobTitle: job.title,
          clientName: job.clientName,
          jurisdiction,
          taxableSalesCents: split.taxableCents,
          exemptSalesCents: split.exemptCents,
          taxCents: split.taxCents,
          grossCents: split.grossCents,
        },
      });
    } else {
      // Payment date (cash basis): each completed payment contributes its proportional share.
      for (const payment of job.payments) {
        if (payment.status !== "completed") continue;
        const when = payment.paidAt ?? payment.updatedAt;
        const parts = getDatePartsInTimezone(when, timezone);
        yearSet.add(parts.year);

        const amt = resolvePaymentAmounts(payment);
        let taxableCents = 0;
        let exemptCents = 0;
        if (split.subtotalCents > 0) {
          taxableCents = Math.round(
            (amt.subtotalCents * split.taxableCents) / split.subtotalCents,
          );
          exemptCents = Math.max(0, amt.subtotalCents - taxableCents);
        } else if (amt.taxCents > 0) {
          taxableCents = amt.subtotalCents;
        } else {
          exemptCents = amt.subtotalCents;
        }

        allRows.push({
          rowYear: parts.year,
          rowMonth: parts.month,
          row: {
            date: when,
            jobId: job.id,
            jobTitle: job.title,
            clientName: job.clientName,
            paymentKind: payment.kind,
            jurisdiction,
            taxableSalesCents: taxableCents,
            exemptSalesCents: exemptCents,
            taxCents: amt.taxCents,
            grossCents: amt.amountCents,
          },
        });
      }
    }
  }

  const availableYears = Array.from(yearSet).sort((a, b) => b - a);
  const filtered =
    period === "yearly"
      ? allRows
      : allRows.filter((item) => item.rowYear === year);

  const periodBuckets = new Map<string, TaxReportPeriodBucket>();
  if (period === "monthly") {
    for (let m = 1; m <= 12; m++) {
      const key = `${year}-${String(m).padStart(2, "0")}`;
      periodBuckets.set(key, {
        key,
        label: `${MONTH_LABELS[m - 1]} ${year}`,
        count: 0,
        taxableSalesCents: 0,
        exemptSalesCents: 0,
        taxCents: 0,
        grossCents: 0,
      });
    }
  } else if (period === "quarterly") {
    for (let q = 1; q <= 4; q++) {
      const key = `${year}-Q${q}`;
      periodBuckets.set(key, {
        key,
        label: `Q${q} ${year}`,
        count: 0,
        taxableSalesCents: 0,
        exemptSalesCents: 0,
        taxCents: 0,
        grossCents: 0,
      });
    }
  } else {
    for (const y of availableYears) {
      const key = String(y);
      periodBuckets.set(key, {
        key,
        label: key,
        count: 0,
        taxableSalesCents: 0,
        exemptSalesCents: 0,
        taxCents: 0,
        grossCents: 0,
      });
    }
  }

  const jurisdictionMap = new Map<string, TaxReportJurisdictionBucket>();
  const totals = {
    count: 0,
    taxableSalesCents: 0,
    exemptSalesCents: 0,
    taxCents: 0,
    grossCents: 0,
  };

  for (const { row, rowYear, rowMonth } of filtered) {
    totals.count += 1;
    totals.taxableSalesCents += row.taxableSalesCents;
    totals.exemptSalesCents += row.exemptSalesCents;
    totals.taxCents += row.taxCents;
    totals.grossCents += row.grossCents;

    const pKey =
      period === "monthly"
        ? `${rowYear}-${String(rowMonth).padStart(2, "0")}`
        : period === "quarterly"
          ? `${rowYear}-Q${Math.ceil(rowMonth / 3)}`
          : String(rowYear);

    const pBucket = periodBuckets.get(pKey);
    if (pBucket) {
      pBucket.count += 1;
      pBucket.taxableSalesCents += row.taxableSalesCents;
      pBucket.exemptSalesCents += row.exemptSalesCents;
      pBucket.taxCents += row.taxCents;
      pBucket.grossCents += row.grossCents;
    }

    const jBucket = jurisdictionMap.get(row.jurisdiction) ?? {
      jurisdiction: row.jurisdiction,
      count: 0,
      taxableSalesCents: 0,
      exemptSalesCents: 0,
      taxCents: 0,
      grossCents: 0,
    };
    jBucket.count += 1;
    jBucket.taxableSalesCents += row.taxableSalesCents;
    jBucket.exemptSalesCents += row.exemptSalesCents;
    jBucket.taxCents += row.taxCents;
    jBucket.grossCents += row.grossCents;
    jurisdictionMap.set(row.jurisdiction, jBucket);
  }

  const rows = filtered
    .map((f) => f.row)
    .sort((a, b) => a.date.getTime() - b.date.getTime());

  const jurisdictions = Array.from(jurisdictionMap.values()).sort(
    (a, b) => b.taxCents - a.taxCents || b.grossCents - a.grossCents,
  );

  return {
    year,
    period,
    basis,
    availableYears,
    totals,
    periods: Array.from(periodBuckets.values()),
    jurisdictions,
    rows,
  };
}

function escapeCsvCell(value: string): string {
  // Prevent CSV formula injection in spreadsheet apps (Excel/Sheets)
  const neutralized = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replaceAll('"', '""')}"`;
  }
  return neutralized;
}

function centsToCsvDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function serializeSalesTaxReportCsv(
  report: SalesTaxReportResult,
  opts: { taxLabel: string; timezone: string },
): string {
  const lines: string[] = [];
  const pushRow = (cols: string[]) => lines.push(cols.map(escapeCsvCell).join(","));

  pushRow([
    "Period",
    report.basis === "payment_date" ? "Payments" : "Jobs",
    "Taxable Sales",
    "Exempt Sales",
    opts.taxLabel,
    "Gross Total",
  ]);
  for (const p of report.periods) {
    pushRow([
      p.label,
      String(p.count),
      centsToCsvDollars(p.taxableSalesCents),
      centsToCsvDollars(p.exemptSalesCents),
      centsToCsvDollars(p.taxCents),
      centsToCsvDollars(p.grossCents),
    ]);
  }
  pushRow([
    "TOTAL",
    String(report.totals.count),
    centsToCsvDollars(report.totals.taxableSalesCents),
    centsToCsvDollars(report.totals.exemptSalesCents),
    centsToCsvDollars(report.totals.taxCents),
    centsToCsvDollars(report.totals.grossCents),
  ]);

  if (report.jurisdictions.length > 0) {
    lines.push("");
    pushRow([
      "Jurisdiction",
      report.basis === "payment_date" ? "Payments" : "Jobs",
      "Taxable Sales",
      "Exempt Sales",
      opts.taxLabel,
      "Gross Total",
    ]);
    for (const j of report.jurisdictions) {
      pushRow([
        j.jurisdiction,
        String(j.count),
        centsToCsvDollars(j.taxableSalesCents),
        centsToCsvDollars(j.exemptSalesCents),
        centsToCsvDollars(j.taxCents),
        centsToCsvDollars(j.grossCents),
      ]);
    }
  }

  lines.push("");
  pushRow([
    report.basis === "payment_date" ? "Payment Date" : "Event Date",
    "Job",
    "Client",
    ...(report.basis === "payment_date" ? ["Payment Type"] : []),
    "Jurisdiction",
    "Taxable Sales",
    "Exempt Sales",
    opts.taxLabel,
    "Gross Total",
  ]);
  for (const row of report.rows) {
    const parts = getDatePartsInTimezone(row.date, opts.timezone);
    const isoDate = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
    pushRow([
      isoDate,
      row.jobTitle,
      row.clientName,
      ...(report.basis === "payment_date" ? [row.paymentKind ?? ""] : []),
      row.jurisdiction,
      centsToCsvDollars(row.taxableSalesCents),
      centsToCsvDollars(row.exemptSalesCents),
      centsToCsvDollars(row.taxCents),
      centsToCsvDollars(row.grossCents),
    ]);
  }

  return `${lines.join("\r\n")}\r\n`;
}
