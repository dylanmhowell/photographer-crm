import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePackageForm } from "../src/lib/packages";
import { planPayments } from "../src/lib/payments-schedule";
import {
  parseProposalTemplateForm,
  renderProposalContract,
} from "../src/lib/proposals";
import {
  buildSalesTaxReport,
  calculateJobTax,
  formatJobTaxLineLabel,
  formatTaxRate,
  parseTaxRatePercent,
  resolveBaseTaxSnapshot,
  resolveJobTotals,
  resolvePaymentAmounts,
  serializeSalesTaxReportCsv,
  TAX_EXEMPT_PRESET_ID,
  type WorkspaceTaxConfig,
} from "../src/lib/tax";

const IDAHO_WORKSPACE: WorkspaceTaxConfig = {
  taxLabel: "Sales tax",
  defaultServiceTaxRateMilliPct: 0,
  defaultItemTaxRateMilliPct: 6000, // 6%
  taxPresets: [
    {
      id: "preset-idaho",
      name: "Idaho",
      serviceRateMilliPct: 6000,
      itemRateMilliPct: 6000,
    },
    {
      id: "preset-oregon",
      name: "Oregon",
      serviceRateMilliPct: 0,
      itemRateMilliPct: 0,
    },
  ],
};

describe("tax rate parsing & formatting", () => {
  it("parses whole and up to 3-decimal percentage rates without float drift", () => {
    assert.equal(parseTaxRatePercent("0"), 0);
    assert.equal(parseTaxRatePercent("6"), 6000);
    assert.equal(parseTaxRatePercent("8.25"), 8250);
    assert.equal(parseTaxRatePercent("6.875%"), 6875);
    assert.equal(parseTaxRatePercent("100"), 100_000);

    assert.equal(parseTaxRatePercent("-1"), null);
    assert.equal(parseTaxRatePercent("101"), null);
    assert.equal(parseTaxRatePercent("6.1234"), null);
    assert.equal(parseTaxRatePercent("abc"), null);
  });

  it("formats milli-percent cleanly", () => {
    assert.equal(formatTaxRate(0), "0%");
    assert.equal(formatTaxRate(6000), "6%");
    assert.equal(formatTaxRate(8250), "8.25%");
    assert.equal(formatTaxRate(6875), "6.875%");
  });
});

describe("service vs item tax rates, presets, and overrides", () => {
  it("applies workspace default service (0%) and item (6%) rates separately", () => {
    const base = resolveBaseTaxSnapshot(IDAHO_WORKSPACE);
    const calc = calculateJobTax(base, [
      {
        name: "Portrait Session",
        kind: "package",
        subtotalCents: 50_000,
        taxCategory: "service",
      },
      {
        name: "Heirloom Album",
        kind: "addon",
        subtotalCents: 100_000,
        taxCategory: "item",
      },
      {
        name: "Travel Fee",
        kind: "addon",
        subtotalCents: 20_000,
        taxCategory: "exempt",
      },
    ]);

    assert.equal(calc.subtotalCents, 170_000);
    assert.equal(calc.taxCents, 6_000); // 6% on $1,000 album only
    assert.equal(calc.totalCents, 176_000);
    assert.equal(calc.lines[0]?.taxCents, 0);
    assert.equal(calc.lines[1]?.taxCents, 6_000);
    assert.equal(calc.lines[2]?.taxCents, 0);
  });

  it("applies Idaho 6% preset by default and allows removing tax for Oregon", () => {
    const idahoBase = resolveBaseTaxSnapshot(IDAHO_WORKSPACE, {
      defaultPresetId: "preset-idaho",
    });
    const idahoCalc = calculateJobTax(idahoBase, [
      {
        name: "8 Hours Wedding Coverage",
        kind: "package",
        subtotalCents: 450_000,
        taxCategory: "service",
      },
    ]);
    assert.equal(idahoCalc.subtotalCents, 450_000);
    assert.equal(idahoCalc.taxCents, 27_000); // $270
    assert.equal(idahoCalc.totalCents, 477_000);
    assert.equal(idahoCalc.snapshot.jurisdiction, "Idaho");
    assert.equal(
      formatJobTaxLineLabel({
        taxCents: idahoCalc.taxCents,
        taxSnapshot: idahoCalc.snapshot,
      }),
      "Sales tax (Idaho · 6%)",
    );

    // Override same wedding package to Oregon (0% preset or job-level exempt)
    const oregonBase = resolveBaseTaxSnapshot(IDAHO_WORKSPACE, {
      defaultPresetId: "preset-idaho",
      selection: { mode: "exempt", jurisdiction: "Oregon" },
    });
    const oregonCalc = calculateJobTax(oregonBase, [
      {
        name: "8 Hours Wedding Coverage",
        kind: "package",
        subtotalCents: 450_000,
        taxCategory: "service",
        // Even if the product had an explicit 6% override, job-level exempt wins
        taxRateOverrideMilliPct: 6000,
      },
    ]);
    assert.equal(oregonCalc.subtotalCents, 450_000);
    assert.equal(oregonCalc.taxCents, 0);
    assert.equal(oregonCalc.totalCents, 450_000);
    assert.equal(oregonCalc.snapshot.exempt, true);
    assert.equal(oregonCalc.snapshot.jurisdiction, "Oregon");
    assert.equal(
      formatJobTaxLineLabel({
        taxCents: oregonCalc.taxCents,
        taxSnapshot: oregonCalc.snapshot,
      }),
      "Sales tax (Oregon · Exempt)",
    );
  });

  it("supports individual product custom rate overrides on proposals", () => {
    const base = resolveBaseTaxSnapshot(IDAHO_WORKSPACE, {
      defaultPresetId: "preset-idaho",
    });
    const calc = calculateJobTax(base, [
      {
        name: "Wedding Package",
        kind: "package",
        subtotalCents: 400_000,
        taxCategory: "service",
      },
      {
        name: "Out-of-state Album",
        kind: "addon",
        subtotalCents: 80_000,
        taxCategory: "item",
        taxRateOverrideMilliPct: 8250, // 8.25% custom override
      },
    ]);

    assert.equal(calc.lines[0]?.taxCents, 24_000); // 6% of $4,000
    assert.equal(calc.lines[1]?.taxCents, 6_600); // 8.25% of $800
    assert.equal(calc.lines[1]?.isOverride, true);
    assert.equal(calc.taxCents, 30_600);
    assert.equal(calc.totalCents, 510_600);
  });
});

describe("payment schedule tax allocation & legacy fallbacks", () => {
  it("splits subtotal and tax proportionally across retainer and final with zero rounding drift", () => {
    // $4,500 subtotal + $270 tax (6%) = $4,770 total; $1,500 fixed retainer
    const planned = planPayments(
      477_000,
      {
        mode: "retainer_then_final",
        retainerType: "fixed",
        retainerValue: 150_000,
        finalDueDaysBefore: 30,
      },
      new Date("2026-10-17T12:00:00Z"),
      { subtotalCents: 450_000, taxCents: 27_000 },
    );

    assert.equal(planned.length, 2);
    const [retainer, final] = planned;
    assert.equal(retainer!.amountCents, 150_000);
    assert.equal(retainer!.subtotalCents + retainer!.taxCents, retainer!.amountCents);
    assert.equal(final!.amountCents, 327_000);
    assert.equal(final!.subtotalCents + final!.taxCents, final!.amountCents);
    assert.equal(retainer!.subtotalCents + final!.subtotalCents, 450_000);
    assert.equal(retainer!.taxCents + final!.taxCents, 27_000);
  });

  it("handles legacy rows created before sales tax columns existed", () => {
    const legacyJob = resolveJobTotals({
      packageTotalCents: 300_000,
      subtotalCents: 0,
      taxCents: 0,
      taxSnapshot: null,
    });
    assert.equal(legacyJob.subtotalCents, 300_000);
    assert.equal(legacyJob.taxCents, 0);
    assert.equal(legacyJob.totalCents, 300_000);

    const legacyPayment = resolvePaymentAmounts({
      amountCents: 150_000,
      subtotalCents: 0,
      taxCents: 0,
    });
    assert.equal(legacyPayment.subtotalCents, 150_000);
    assert.equal(legacyPayment.taxCents, 0);
  });
});

describe("sales tax reports & CSV export", () => {
  const sampleJobs = [
    {
      id: "job-idaho",
      title: "Idaho Wedding",
      clientName: "Alice & Bob",
      status: "booked",
      eventDate: new Date("2026-08-15T18:00:00Z"), // Q3
      subtotalCents: 400_000,
      taxCents: 24_000,
      packageTotalCents: 424_000,
      taxSnapshot: {
        label: "Sales tax",
        jurisdiction: "Idaho",
        presetId: "preset-idaho",
        exempt: false,
        serviceRateMilliPct: 6000,
        itemRateMilliPct: 6000,
        lines: [
          {
            name: "Wedding",
            kind: "package" as const,
            subtotalCents: 400_000,
            taxCategory: "service" as const,
            appliedRateMilliPct: 6000,
            taxCents: 24_000,
          },
        ],
      },
      payments: [
        {
          id: "pay-1",
          kind: "retainer",
          status: "completed",
          amountCents: 150_000,
          subtotalCents: 141_509,
          taxCents: 8_491,
          paidAt: new Date("2026-02-10T18:00:00Z"), // Q1
          updatedAt: new Date("2026-02-10T18:00:00Z"),
        },
        {
          id: "pay-2",
          kind: "final",
          status: "pending",
          amountCents: 274_000,
          subtotalCents: 258_491,
          taxCents: 15_509,
          paidAt: null,
          updatedAt: new Date("2026-02-10T18:00:00Z"),
        },
      ],
    },
    {
      id: "job-oregon",
      title: "Oregon Elopement",
      clientName: "=SUM(A1:A2)",
      status: "completed",
      eventDate: new Date("2026-05-20T18:00:00Z"), // Q2
      subtotalCents: 250_000,
      taxCents: 0,
      packageTotalCents: 250_000,
      taxSnapshot: {
        label: "Sales tax",
        jurisdiction: "Oregon",
        presetId: TAX_EXEMPT_PRESET_ID,
        exempt: true,
        serviceRateMilliPct: 0,
        itemRateMilliPct: 0,
        lines: [
          {
            name: "Elopement",
            kind: "package" as const,
            subtotalCents: 250_000,
            taxCategory: "service" as const,
            appliedRateMilliPct: 0,
            taxCents: 0,
          },
        ],
      },
      payments: [
        {
          id: "pay-3",
          kind: "booking",
          status: "completed",
          amountCents: 250_000,
          subtotalCents: 250_000,
          taxCents: 0,
          paidAt: new Date("2026-04-05T18:00:00Z"), // Q2
          updatedAt: new Date("2026-04-05T18:00:00Z"),
        },
      ],
    },
    {
      id: "job-cancelled",
      title: "Cancelled Shoot",
      clientName: "Nobody",
      status: "cancelled",
      eventDate: new Date("2026-06-01T18:00:00Z"),
      subtotalCents: 100_000,
      taxCents: 6_000,
      packageTotalCents: 106_000,
      taxSnapshot: null,
      payments: [],
    },
  ];

  it("groups by event date quarterly and separates Idaho taxable vs Oregon exempt", () => {
    const report = buildSalesTaxReport({
      jobs: sampleJobs,
      period: "quarterly",
      basis: "event_date",
      year: 2026,
      timezone: "America/Boise",
    });

    assert.equal(report.totals.count, 2);
    assert.equal(report.totals.taxableSalesCents, 400_000);
    assert.equal(report.totals.exemptSalesCents, 250_000);
    assert.equal(report.totals.taxCents, 24_000);
    assert.equal(report.totals.grossCents, 674_000);

    const q2 = report.periods.find((p) => p.key === "2026-Q2")!;
    const q3 = report.periods.find((p) => p.key === "2026-Q3")!;
    assert.equal(q2.exemptSalesCents, 250_000);
    assert.equal(q2.taxCents, 0);
    assert.equal(q3.taxableSalesCents, 400_000);
    assert.equal(q3.taxCents, 24_000);

    assert.equal(report.jurisdictions.length, 2);
    assert.equal(report.jurisdictions[0]?.jurisdiction, "Idaho");
    assert.equal(report.jurisdictions[0]?.taxCents, 24_000);
    assert.equal(report.jurisdictions[1]?.jurisdiction, "Oregon");
    assert.equal(report.jurisdictions[1]?.exemptSalesCents, 250_000);
  });

  it("groups by payment date (cash basis) using completed payments only", () => {
    const report = buildSalesTaxReport({
      jobs: sampleJobs,
      period: "quarterly",
      basis: "payment_date",
      year: 2026,
      timezone: "America/Boise",
    });

    assert.equal(report.totals.count, 2);
    const q1 = report.periods.find((p) => p.key === "2026-Q1")!;
    const q2 = report.periods.find((p) => p.key === "2026-Q2")!;
    assert.equal(q1.taxCents, 8_491);
    assert.equal(q1.taxableSalesCents, 141_509);
    assert.equal(q2.exemptSalesCents, 250_000);
    assert.equal(q2.taxCents, 0);
  });

  it("neutralizes CSV formula injection in exported sales tax CSV", () => {
    const report = buildSalesTaxReport({
      jobs: sampleJobs,
      period: "monthly",
      basis: "event_date",
      year: 2026,
      timezone: "America/Boise",
    });
    const csv = serializeSalesTaxReportCsv(report, {
      taxLabel: "Sales tax",
      timezone: "America/Boise",
    });
    assert.ok(csv.includes("'=SUM(A1:A2)"));
    assert.ok(csv.includes("Idaho,1,4000.00,0.00,240.00,4240.00"));
  });
});

describe("forms and contract merge fields", () => {
  it("parses package & proposal template forms with tax fields", () => {
    const pkgForm = new FormData();
    pkgForm.set("name", "Wedding Photography");
    pkgForm.set("priceDollars", "4500");
    pkgForm.set("category", "wedding");
    pkgForm.set("taxCategory", "service");
    pkgForm.set("taxPresetId", "preset-idaho");
    pkgForm.set("paymentMode", "pay_in_full");
    pkgForm.set("finalReminderDaysBeforeDue", "7");
    pkgForm.set("active", "on");

    const parsedPkg = parsePackageForm(pkgForm);
    assert.equal(parsedPkg.ok, true);
    if (parsedPkg.ok) {
      assert.equal(parsedPkg.data.taxCategory, "service");
      assert.equal(parsedPkg.data.taxPresetId, "preset-idaho");
      assert.equal(parsedPkg.data.taxRateOverrideMilliPct, null);
    }

    const tplForm = new FormData();
    tplForm.set("name", "Wedding Proposal");
    tplForm.set("taxPresetId", "preset-idaho");
    tplForm.set("optionName", "8 Hours");
    tplForm.set("optionPrice", "4500");
    tplForm.set("optionTaxCategory", "service");
    tplForm.set("optionTaxRateOverride", "");
    tplForm.set("addonName", "Album");
    tplForm.set("addonPrice", "800");
    tplForm.set("addonTaxCategory", "item");
    tplForm.set("addonTaxRateOverride", "8.25");
    tplForm.set("paymentMode", "pay_in_full");
    tplForm.set("finalReminderDaysBeforeDue", "7");
    tplForm.set("active", "on");

    const parsedTpl = parseProposalTemplateForm(tplForm);
    assert.equal(parsedTpl.ok, true);
    if (parsedTpl.ok) {
      assert.equal(parsedTpl.data.taxPresetId, "preset-idaho");
      assert.equal(parsedTpl.data.options[0]?.taxCategory, "service");
      assert.equal(parsedTpl.data.addons[0]?.taxCategory, "item");
      assert.equal(parsedTpl.data.addons[0]?.taxRateOverrideMilliPct, 8250);
    }
  });

  it("renders subtotal, taxLabel, taxAmount, and packageTotal in contracts", () => {
    const body = renderProposalContract({
      template:
        "Subtotal: {{subtotal}} | {{taxLabel}}: {{taxAmount}} | Total: {{packageTotal}}",
      studio: { name: "Studio" },
      clientName: "Alex",
      eventDate: new Date("2026-10-17T12:00:00Z"),
      timezone: "America/Boise",
      packageName: "Wedding",
      addons: [],
      subtotalCents: 450_000,
      taxCents: 27_000,
      taxLabel: "Sales tax",
      totalCents: 477_000,
      schedule: { mode: "pay_in_full" },
    });
    assert.equal(
      body,
      "Subtotal: $4,500.00 | Sales tax: $270.00 | Total: $4,770.00",
    );
  });
});
