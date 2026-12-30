import type { APIRoute } from "astro";
import { and, eq, ne } from "drizzle-orm";
import { jobs } from "../../../db/schema";
import { requirePhotographer } from "../../../lib/request";
import {
  buildSalesTaxReport,
  normalizeTaxLabel,
  normalizeTaxReportBasis,
  normalizeTaxReportPeriod,
  serializeSalesTaxReportCsv,
} from "../../../lib/tax";

export const GET: APIRoute = async (context) => {
  const { user, workspace, db } = await requirePhotographer(context);
  if (!user || !workspace) {
    return new Response("Unauthorized", { status: 401 });
  }

  const period = normalizeTaxReportPeriod(
    context.url.searchParams.get("period") ?? workspace.taxReportPeriod,
  );
  const basis = normalizeTaxReportBasis(
    context.url.searchParams.get("basis") ?? workspace.taxReportBasis,
  );
  const currentYear = new Date().getUTCFullYear();
  const requestedYearRaw = Number(context.url.searchParams.get("year"));
  const year =
    Number.isInteger(requestedYearRaw) &&
    requestedYearRaw >= 2000 &&
    requestedYearRaw <= 2100
      ? requestedYearRaw
      : currentYear;

  const workspaceJobs = await db.query.jobs.findMany({
    where: and(eq(jobs.workspaceId, workspace.id), ne(jobs.status, "cancelled")),
    columns: {
      id: true,
      title: true,
      status: true,
      eventDate: true,
      packageTotalCents: true,
      subtotalCents: true,
      taxCents: true,
      taxSnapshot: true,
    },
    with: {
      client: { columns: { name: true } },
      payments: {
        columns: {
          id: true,
          kind: true,
          status: true,
          amountCents: true,
          subtotalCents: true,
          taxCents: true,
          paidAt: true,
          updatedAt: true,
        },
      },
    },
  });

  const report = buildSalesTaxReport({
    jobs: workspaceJobs.map((j) => ({
      id: j.id,
      title: j.title,
      clientName: j.client?.name ?? "Client",
      status: j.status,
      eventDate: j.eventDate,
      packageTotalCents: j.packageTotalCents,
      subtotalCents: j.subtotalCents,
      taxCents: j.taxCents,
      taxSnapshot: j.taxSnapshot,
      payments: j.payments,
    })),
    period,
    basis,
    year,
    timezone: workspace.timezone,
  });

  const csv = serializeSalesTaxReportCsv(report, {
    taxLabel: normalizeTaxLabel(workspace.taxLabel),
    timezone: workspace.timezone,
  });

  const filename =
    period === "yearly"
      ? `sales-tax-yearly-${basis}.csv`
      : `sales-tax-${year}-${period}-${basis}.csv`;

  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
};
