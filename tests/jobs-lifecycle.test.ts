import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assessJobDeletionRisk,
  filterJobsByTab,
  inferActiveJobStatus,
  isActiveJobStatus,
  isStrongDeleteConfirmed,
  resolveJobStatusAction,
} from "../src/lib/jobs";
import { resolveError, resolveNotice } from "../src/lib/notices";

describe("assessJobDeletionRisk", () => {
  it("marks unsigned jobs with only pending/failed/refunded payments as low-risk", () => {
    const risk = assessJobDeletionRisk({
      clientSignedAt: null,
      photographerSignedAt: null,
      signwellDocumentId: null,
      payments: [
        { status: "pending", amountCents: 150_000 },
        { status: "failed", amountCents: 50_000 },
        { status: "refunded", amountCents: 25_000 },
      ],
    });
    assert.equal(risk.requiresStrongConfirmation, false);
    assert.equal(risk.hasCompletedPayments, false);
    assert.equal(risk.completedPaymentCount, 0);
    assert.equal(risk.paidCents, 0);
    assert.equal(risk.hasSignedContract, false);
  });

  it("flags jobs with completed payments as requiring strong confirmation", () => {
    const risk = assessJobDeletionRisk({
      clientSignedAt: null,
      photographerSignedAt: null,
      signwellDocumentId: null,
      payments: [
        { status: "completed", amountCents: 150_000 },
        { status: "pending", amountCents: 250_000 },
        { status: "completed", amountCents: 50_000 },
      ],
    });
    assert.equal(risk.requiresStrongConfirmation, true);
    assert.equal(risk.hasCompletedPayments, true);
    assert.equal(risk.completedPaymentCount, 2);
    assert.equal(risk.paidCents, 200_000);
    assert.equal(risk.hasSignedContract, false);
  });

  it("flags jobs with client signature, photographer counter-signature, SignWell document, or paid+signed", () => {
    const clientSigned = assessJobDeletionRisk({
      clientSignedAt: new Date("2026-05-01T12:00:00Z"),
      photographerSignedAt: null,
      signwellDocumentId: null,
      payments: [],
    });
    assert.equal(clientSigned.requiresStrongConfirmation, true);
    assert.equal(clientSigned.hasSignedContract, true);
    assert.equal(clientSigned.hasClientSignature, true);
    assert.equal(clientSigned.hasPhotographerSignature, false);
    assert.equal(clientSigned.hasSignwellDocument, false);

    const photographerSignedOnly = assessJobDeletionRisk({
      clientSignedAt: null,
      photographerSignedAt: new Date("2026-05-02T12:00:00Z"),
      signwellDocumentId: null,
      payments: [],
    });
    assert.equal(photographerSignedOnly.requiresStrongConfirmation, true);
    assert.equal(photographerSignedOnly.hasSignedContract, true);
    assert.equal(photographerSignedOnly.hasPhotographerSignature, true);

    const signwellOnly = assessJobDeletionRisk({
      clientSignedAt: null,
      photographerSignedAt: null,
      signwellDocumentId: "sw_doc_123",
      payments: [],
    });
    assert.equal(signwellOnly.requiresStrongConfirmation, true);
    assert.equal(signwellOnly.hasSignedContract, true);
    assert.equal(signwellOnly.hasSignwellDocument, true);

    const paidAndSigned = assessJobDeletionRisk({
      clientSignedAt: new Date("2026-05-01T12:00:00Z"),
      photographerSignedAt: new Date("2026-05-02T12:00:00Z"),
      signwellDocumentId: "sw_doc_456",
      payments: [{ status: "completed", amountCents: 150_000 }],
    });
    assert.equal(paidAndSigned.requiresStrongConfirmation, true);
    assert.equal(paidAndSigned.hasCompletedPayments, true);
    assert.equal(paidAndSigned.hasSignedContract, true);
    assert.equal(paidAndSigned.paidCents, 150_000);
  });
});

describe("inferActiveJobStatus", () => {
  it("reopens to booked when a retainer or booking payment is completed", () => {
    assert.equal(
      inferActiveJobStatus({
        clientSignedAt: new Date("2026-05-01T12:00:00Z"),
        payments: [{ status: "completed", kind: "retainer" }],
      }),
      "booked",
    );
    assert.equal(
      inferActiveJobStatus({
        clientSignedAt: null,
        payments: [{ status: "completed", kind: "booking" }],
      }),
      "booked",
    );
  });

  it("does not promote to booked on a final-only payment without booking/retainer", () => {
    assert.equal(
      inferActiveJobStatus({
        clientSignedAt: null,
        payments: [{ status: "completed", kind: "final" }],
      }),
      "proposal",
    );
  });

  it("reopens to contract_signed when signed without a completed booking/retainer payment", () => {
    assert.equal(
      inferActiveJobStatus({
        clientSignedAt: new Date("2026-05-01T12:00:00Z"),
        payments: [{ status: "pending", kind: "retainer" }],
      }),
      "contract_signed",
    );
    assert.equal(
      inferActiveJobStatus({
        clientSignedAt: new Date("2026-05-01T12:00:00Z"),
        payments: [{ status: "refunded", kind: "retainer" }],
      }),
      "contract_signed",
    );
  });

  it("reopens to proposal when neither booked nor signed", () => {
    assert.equal(
      inferActiveJobStatus({
        clientSignedAt: null,
        payments: [{ status: "pending", kind: "booking" }],
      }),
      "proposal",
    );
  });
});

describe("resolveJobStatusAction & isStrongDeleteConfirmed", () => {
  it("validates complete, cancel, and reopen transitions", () => {
    assert.deepEqual(
      resolveJobStatusAction(
        { status: "booked", clientSignedAt: null, payments: [] },
        "complete",
      ),
      { ok: true, nextStatus: "completed", changed: true },
    );
    assert.deepEqual(
      resolveJobStatusAction(
        { status: "completed", clientSignedAt: null, payments: [] },
        "complete",
      ),
      { ok: true, nextStatus: "completed", changed: false },
    );
    assert.deepEqual(
      resolveJobStatusAction(
        { status: "cancelled", clientSignedAt: null, payments: [] },
        "complete",
      ),
      { ok: false, error: "job_invalid_action" },
    );
    assert.deepEqual(
      resolveJobStatusAction(
        { status: "booked", clientSignedAt: null, payments: [] },
        "reopen",
      ),
      { ok: false, error: "job_invalid_action" },
    );
    assert.deepEqual(
      resolveJobStatusAction(
        {
          status: "cancelled",
          clientSignedAt: new Date("2026-05-01T12:00:00Z"),
          payments: [{ status: "completed", kind: "retainer" }],
        },
        "reopen",
      ),
      { ok: true, nextStatus: "booked", changed: true },
    );
  });

  it("enforces strong delete confirmation only when risk requires it", () => {
    assert.equal(
      isStrongDeleteConfirmed(
        { requiresStrongConfirmation: false },
        { confirmText: "", acknowledged: false },
      ),
      true,
    );
    assert.equal(
      isStrongDeleteConfirmed(
        { requiresStrongConfirmation: true },
        { confirmText: "DELETE", acknowledged: false },
      ),
      false,
    );
    assert.equal(
      isStrongDeleteConfirmed(
        { requiresStrongConfirmation: true },
        { confirmText: "WRONG", acknowledged: true },
      ),
      false,
    );
    assert.equal(
      isStrongDeleteConfirmed(
        { requiresStrongConfirmation: true },
        { confirmText: " delete ", acknowledged: true },
      ),
      true,
    );
  });
});

describe("job list tab filtering", () => {
  const sample = [
    { id: "1", status: "lead" },
    { id: "2", status: "proposal" },
    { id: "3", status: "contract_signed" },
    { id: "4", status: "booked" },
    { id: "5", status: "completed" },
    { id: "6", status: "cancelled" },
  ];

  it("classifies active vs closed statuses accurately", () => {
    assert.equal(isActiveJobStatus("lead"), true);
    assert.equal(isActiveJobStatus("proposal"), true);
    assert.equal(isActiveJobStatus("contract_signed"), true);
    assert.equal(isActiveJobStatus("booked"), true);
    assert.equal(isActiveJobStatus("completed"), false);
    assert.equal(isActiveJobStatus("cancelled"), false);
  });

  it("filters jobs by active, completed, cancelled, and all tabs", () => {
    assert.deepEqual(
      filterJobsByTab(sample, "active").map((j) => j.id),
      ["1", "2", "3", "4"],
    );
    assert.deepEqual(
      filterJobsByTab(sample, "completed").map((j) => j.id),
      ["5"],
    );
    assert.deepEqual(
      filterJobsByTab(sample, "cancelled").map((j) => j.id),
      ["6"],
    );
    assert.deepEqual(
      filterJobsByTab(sample, "all").map((j) => j.id),
      ["1", "2", "3", "4", "5", "6"],
    );
  });
});

describe("job lifecycle notices and errors", () => {
  it("resolves all new job status/delete notice and error codes", () => {
    assert.ok(resolveNotice("job_completed"));
    assert.ok(resolveNotice("job_marked_cancelled"));
    assert.ok(resolveNotice("job_reopened"));
    assert.ok(resolveNotice("job_deleted"));
    assert.ok(resolveError("job_delete_confirm_required"));
    assert.ok(resolveError("job_invalid_action"));
  });
});
