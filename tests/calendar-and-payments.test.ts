import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { indexJobsByDateKey, parseMonthParam } from "../src/lib/calendar";
import { dollarsToCents, formatCents } from "../src/lib/money";
import {
  balanceDueCents,
  nextOpenPayment,
  planPayments,
} from "../src/lib/payments-schedule";
import { zonedWallTimeToUtc } from "../src/lib/solar";

describe("calendar helpers", () => {
  it("falls back safely on invalid month parameters like '2026-99'", () => {
    const parsed = parseMonthParam("2026-99");
    assert.equal(Number.isNaN(parsed.getTime()), false);
  });

  it("anchors valid month parameters to 00:00:00Z so day-1 morning events are included", () => {
    const start = parseMonthParam("2026-06");
    assert.equal(start.toISOString(), "2026-06-01T00:00:00.000Z");
    const sydneyMorning = new Date("2026-06-01T01:00:00Z");
    assert.ok(sydneyMorning >= start);
  });

  it("indexes evening portrait jobs by studio timezone date instead of next UTC day", () => {
    const eveningDenver = zonedWallTimeToUtc(2026, 6, 15, 19, 0, "America/Denver");
    const map = indexJobsByDateKey(
      [
        {
          id: "j1",
          title: "Sunset Portraits",
          status: "booked",
          eventDate: eveningDenver,
          client: { name: "Alex" },
        },
      ],
      "America/Denver",
    );
    assert.equal(map.has("2026-06-15"), true);
    assert.equal(map.has("2026-06-16"), false);
  });
});

describe("payment schedule & money helpers", () => {
  it("omits a $0 final payment when fixed retainer covers or exceeds the package total", () => {
    const planned = planPayments(
      100_000,
      {
        mode: "retainer_then_final",
        retainerType: "fixed",
        retainerValue: 150_000,
        finalDueDaysBefore: 30,
      },
      new Date("2026-10-17T18:00:00Z"),
    );
    assert.equal(planned.length, 1);
    assert.equal(planned[0]!.kind, "retainer");
    assert.equal(planned[0]!.amountCents, 100_000);
  });

  it("splits retainer and final balance cleanly for percentage schedules", () => {
    const planned = planPayments(
      85_000,
      {
        mode: "retainer_then_final",
        retainerType: "percent",
        retainerValue: 50,
        finalDueDaysBefore: 7,
      },
      new Date("2026-10-17T18:00:00Z"),
    );
    assert.equal(planned.length, 2);
    assert.equal(planned[0]!.amountCents, 42_500);
    assert.equal(planned[1]!.amountCents, 42_500);
    assert.equal(planned[1]!.dueAt?.toISOString().slice(0, 10), "2026-10-10");
  });

  it("skips completed and refunded payments in nextOpenPayment", () => {
    const next = nextOpenPayment([
      { kind: "retainer", status: "refunded", amountCents: 50_000 },
      { kind: "final", status: "pending", amountCents: 50_000 },
    ]);
    assert.equal(next?.kind, "final");
  });

  it("computes balanceDueCents and formats currency", () => {
    assert.equal(
      balanceDueCents(450_000, [
        { status: "completed", amountCents: 150_000 },
        { status: "pending", amountCents: 300_000 },
      ]),
      300_000,
    );
    assert.equal(formatCents(450_000), "$4,500.00");
    assert.equal(dollarsToCents(19.99), 1999);
  });
});
