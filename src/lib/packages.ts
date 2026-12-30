import type {
  PackageAutomations,
  PaymentSchedule,
  TaxCategory,
} from "../db/schema";
import { dollarsToCents } from "./money";
import {
  normalizeTaxCategory,
  parseOptionalTaxRatePercent,
  TAX_EXEMPT_PRESET_ID,
} from "./tax";

export type ParsedPackageInput = {
  name: string;
  description: string | null;
  category: string;
  priceCents: number;
  taxCategory: TaxCategory;
  taxPresetId: string | null;
  taxRateOverrideMilliPct: number | null;
  paymentSchedule: PaymentSchedule;
  automations: PackageAutomations;
  contractBody: string | null;
  active: boolean;
};

export type PackageParseResult =
  | { ok: true; data: ParsedPackageInput }
  | {
      ok: false;
      errorCode:
        | "invalid_package"
        | "invalid_amount"
        | "invalid_tax_rate"
        | "invalid_payment_schedule";
    };

function parseDollarsField(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) return null;
  return dollarsToCents(num);
}

export function parsePackageForm(form: FormData): PackageParseResult {
  const name = String(form.get("name") ?? "").trim();
  if (!name || name.length > 120) {
    return { ok: false, errorCode: "invalid_package" };
  }

  const descriptionRaw = String(form.get("description") ?? "").trim();
  if (descriptionRaw.length > 2_000) {
    return { ok: false, errorCode: "invalid_package" };
  }

  const categoryRaw = String(form.get("category") ?? "other").trim();
  const category =
    categoryRaw === "wedding" ||
    categoryRaw === "portrait" ||
    categoryRaw === "other"
      ? categoryRaw
      : "other";

  const priceCents = parseDollarsField(String(form.get("priceDollars") ?? ""));
  if (priceCents === null) {
    return { ok: false, errorCode: "invalid_amount" };
  }

  const taxCategory = normalizeTaxCategory(String(form.get("taxCategory") ?? "service"));
  const taxPresetRaw = String(form.get("taxPresetId") ?? "").trim();
  const taxPresetId =
    taxPresetRaw === ""
      ? null
      : taxPresetRaw === TAX_EXEMPT_PRESET_ID
        ? TAX_EXEMPT_PRESET_ID
        : taxPresetRaw.slice(0, 64);

  const taxRateOverride = parseOptionalTaxRatePercent(
    String(form.get("taxRateOverride") ?? ""),
  );
  if (taxRateOverride === undefined) {
    return { ok: false, errorCode: "invalid_tax_rate" };
  }

  const scheduleMode = String(form.get("paymentMode") ?? "pay_in_full").trim();
  let paymentSchedule: PaymentSchedule;

  if (scheduleMode === "pay_in_full") {
    paymentSchedule = { mode: "pay_in_full" };
  } else if (scheduleMode === "retainer_then_final") {
    const retainerType = String(form.get("retainerType") ?? "fixed").trim();
    const retainerRaw = String(form.get("retainerValue") ?? "").trim();
    const finalDueRaw = String(form.get("finalDueDaysBefore") ?? "30").trim();
    const finalDueDaysBefore = Number(finalDueRaw);

    if (
      !Number.isInteger(finalDueDaysBefore) ||
      finalDueDaysBefore < 0 ||
      finalDueDaysBefore > 365
    ) {
      return { ok: false, errorCode: "invalid_payment_schedule" };
    }

    if (retainerType === "fixed") {
      const retainerCents = parseDollarsField(retainerRaw);
      if (retainerCents === null || retainerCents <= 0) {
        return { ok: false, errorCode: "invalid_payment_schedule" };
      }
      paymentSchedule = {
        mode: "retainer_then_final",
        retainerType: "fixed",
        retainerValue: retainerCents,
        finalDueDaysBefore,
      };
    } else if (retainerType === "percent") {
      const pct = Number(retainerRaw);
      if (!Number.isInteger(pct) || pct < 1 || pct > 99) {
        return { ok: false, errorCode: "invalid_payment_schedule" };
      }
      paymentSchedule = {
        mode: "retainer_then_final",
        retainerType: "percent",
        retainerValue: pct,
        finalDueDaysBefore,
      };
    } else {
      return { ok: false, errorCode: "invalid_payment_schedule" };
    }
  } else {
    return { ok: false, errorCode: "invalid_payment_schedule" };
  }

  const questionnaireRaw = String(form.get("questionnaireDaysBefore") ?? "").trim();
  let questionnaireDaysBefore: number | null = null;
  if (questionnaireRaw !== "") {
    const days = Number(questionnaireRaw);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      return { ok: false, errorCode: "invalid_package" };
    }
    questionnaireDaysBefore = days;
  }

  const reminderRaw = String(form.get("finalReminderDaysBeforeDue") ?? "7").trim();
  const finalReminderDaysBeforeDue = Number(reminderRaw);
  if (
    !Number.isInteger(finalReminderDaysBeforeDue) ||
    finalReminderDaysBeforeDue < 0 ||
    finalReminderDaysBeforeDue > 90
  ) {
    return { ok: false, errorCode: "invalid_package" };
  }

  const contractBodyRaw = String(form.get("contractBody") ?? "").trim();
  if (contractBodyRaw.length > 50_000) {
    return { ok: false, errorCode: "invalid_package" };
  }

  const active =
    form.get("active") === "on" ||
    form.get("active") === "true" ||
    form.get("active") === "1";

  return {
    ok: true,
    data: {
      name,
      description: descriptionRaw || null,
      category,
      priceCents,
      taxCategory,
      taxPresetId,
      taxRateOverrideMilliPct: taxRateOverride,
      paymentSchedule,
      automations: {
        questionnaireDaysBefore,
        finalReminderDaysBeforeDue,
      },
      contractBody: contractBodyRaw || null,
      active,
    },
  };
}
