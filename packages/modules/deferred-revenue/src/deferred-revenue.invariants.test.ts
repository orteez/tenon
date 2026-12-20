import {
  type Actor,
  GuardViolationError,
  InvalidStateTransitionError,
  PeriodLockedError,
  RbacError,
  ScheduleCompleteError,
  createFiscalPeriod,
  createRecord,
  executeTransition,
  getRecord,
  getTrialBalance,
  listJournalEntries,
  runScheduledTransitions,
  setFiscalPeriodStatus,
  updateRecord,
} from "@tenon/kernel";
import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";
import {
  type SimEnvironment,
  assertKernelInvariants,
  createSimEnvironment,
  runModuleFuzzSuite,
} from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";
import { deferredRevenueManifest } from "./manifest.js";
import { DEFERRED_REVENUE_SEEDS } from "./seed.js";

const billingOps: Actor = { id: "u_billing_ops", roles: ["billing_ops"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };
const revenueAccountant: Actor = { id: "u_rev_acct", roles: ["revenue_accountant"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

const MONTHS_2027 = ["p2027_01", "p2027_02", "p2027_03", "p2027_04"] as const;

async function createMonthlyPeriods(env: SimEnvironment): Promise<void> {
  for (const [idx, id] of MONTHS_2027.entries()) {
    await createFiscalPeriod(env.db, {
      id,
      name: `2027-0${idx + 1}`,
      startDate: new Date(Date.UTC(2027, idx, 1)),
      endDate: new Date(Date.UTC(2027, idx + 1, 0, 23, 59, 59, 999)),
    });
  }
}

async function createCollectedContract(
  env: SimEnvironment,
  opts: { id: string; amountCents: number; start: string; end: string },
): Promise<string> {
  const { record } = await createRecord(
    env.db,
    deferredRevenueManifest,
    {
      id: opts.id,
      data: {
        contractRef: `DEF-${opts.id}`,
        customerName: "Ratable Test Customer",
        billingCycle: "QUARTERLY",
        servicePeriodStart: opts.start,
        servicePeriodEnd: opts.end,
        currency: "USD",
      },
      lines: {
        items: [
          {
            sku: "SAAS-TEST",
            description: "Subscription",
            quantity: 1,
            unitPriceCents: opts.amountCents,
          },
        ],
      },
    },
    billingOps,
  );
  await executeTransition(env.db, deferredRevenueManifest, {
    recordId: record.id,
    transitionId: "collect_upfront",
    actor: treasurer,
    postingDate: new Date("2026-12-15T12:00:00.000Z"),
  });
  return record.id;
}

async function recognitionAmounts(env: SimEnvironment, recordId: string): Promise<number[]> {
  const entries = await listJournalEntries(env.db, {
    moduleId: deferredRevenueManifest.id,
    recordId,
  });
  return entries
    .filter((e) => e.entry.transitionId === "recognize_period")
    .sort((a, b) => a.entry.postingDate.getTime() - b.entry.postingDate.getTime())
    .map((e) =>
      e.lines
        .filter((l) => l.side === "debit" && l.accountCode === "2300")
        .reduce((sum, l) => sum + l.amountCents, 0),
    );
}

async function balances(env: SimEnvironment): Promise<Map<string, number>> {
  const tb = await getTrialBalance(env.db);
  expect(tb.isBalanced).toBe(true);
  return new Map(tb.accounts.map((a) => [a.code, a.netBalanceCents]));
}

describe("@tenon/module-deferred-revenue invariants", () => {
  it("completes draft -> collected -> (12 monthly installments) -> recognized with balanced GL postings", async () => {
    const env = await createSimEnvironment([deferredRevenueManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        deferredRevenueManifest,
        {
          data: {
            contractRef: "DEF-2026-9001",
            customerName: "Alder Cloud Technologies",
            billingCycle: "ANNUAL",
            servicePeriodStart: "2026-07-01",
            servicePeriodEnd: "2027-06-30",
            currency: "USD",
            notes: "Prepaid annual enterprise contract",
          },
          lines: {
            items: [
              {
                sku: "SAAS-ENT-YR",
                description: "Enterprise Platform — Annual Subscription",
                quantity: 1,
                unitPriceCents: 10_000_000,
              },
              {
                sku: "SAAS-SUP-YR",
                description: "Premium 24/7 Support Add-On",
                quantity: 1,
                unitPriceCents: 2_000_000,
              },
            ],
          },
        },
        billingOps,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.amountCents).toBe(12_000_000);

      // Unauthorized collection attempt by billing_ops must fail with RbacError
      await expect(
        executeTransition(env.db, deferredRevenueManifest, {
          recordId: draft.id,
          transitionId: "collect_upfront",
          actor: billingOps,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Locking fiscal period must block upfront collection (posts DR 1000 / CR 2300)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, deferredRevenueManifest, {
          recordId: draft.id,
          transitionId: "collect_upfront",
          actor: treasurer,
          postingDate: new Date("2026-07-01T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and collect upfront payment as treasurer: DR 1000 / CR 2300
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const collectedRes = await executeTransition(env.db, deferredRevenueManifest, {
        recordId: draft.id,
        transitionId: "collect_upfront",
        actor: treasurer,
        postingDate: new Date("2026-07-01T12:00:00.000Z"),
      });
      expect(collectedRes.record.state).toBe("collected");
      expect(collectedRes.journalEntries).toHaveLength(1);

      const midTb = await getTrialBalance(env.db);
      expect(midTb.isBalanced).toBe(true);
      const midByCode = new Map(midTb.accounts.map((a) => [a.code, a]));
      expect(midByCode.get("1000")?.netBalanceCents).toBe(12_000_000);
      expect(midByCode.get("2300")?.netBalanceCents).toBe(12_000_000);
      expect(midByCode.get("4000")?.netBalanceCents ?? 0).toBe(0);

      // Amount-driving data is locked once collected (no editable fields in "collected")
      await expect(
        updateRecord(
          env.db,
          deferredRevenueManifest,
          draft.id,
          { data: { servicePeriodEnd: "2028-06-30" } },
          financeManager,
        ),
      ).rejects.toBeInstanceOf(InvalidStateTransitionError);

      // Unauthorized recognition attempt by treasurer must fail with RbacError
      await expect(
        executeTransition(env.db, deferredRevenueManifest, {
          recordId: draft.id,
          transitionId: "recognize_period",
          actor: treasurer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // 12 monthly installments of $10,000 (DR 2300 / CR 4000); the 12th completes to recognized
      const states: string[] = [];
      for (let month = 0; month < 12; month += 1) {
        const res = await executeTransition(env.db, deferredRevenueManifest, {
          recordId: draft.id,
          transitionId: "recognize_period",
          actor: month % 2 === 0 ? revenueAccountant : financeManager,
          postingDate: new Date(Date.UTC(2026, 6 + month + 1, 0, 12)),
        });
        expect(res.journalEntries).toHaveLength(1);
        expect(res.schedule).toMatchObject({
          installmentCents: 1_000_000,
          completes: month === 11,
        });
        states.push(res.record.state);
      }
      expect(states).toEqual([...Array(11).fill("collected"), "recognized"]);
      expect(await recognitionAmounts(env, draft.id)).toEqual(Array(12).fill(1_000_000));

      // Recognized is outside the scheduled transition's `from`
      await expect(
        executeTransition(env.db, deferredRevenueManifest, {
          recordId: draft.id,
          transitionId: "recognize_period",
          actor: revenueAccountant,
        }),
      ).rejects.toBeInstanceOf(InvalidStateTransitionError);

      const finalTb = await getTrialBalance(env.db);
      expect(finalTb.isBalanced).toBe(true);
      expect(finalTb.totalDebitCents).toBe(24_000_000);
      expect(finalTb.totalCreditCents).toBe(24_000_000);

      const finalByCode = new Map(finalTb.accounts.map((a) => [a.code, a]));
      expect(finalByCode.get("1000")?.netBalanceCents).toBe(12_000_000);
      expect(finalByCode.get("2300")?.netBalanceCents).toBe(0);
      expect(finalByCode.get("4000")?.netBalanceCents).toBe(12_000_000);

      const report = await assertKernelInvariants(env.db, [deferredRevenueManifest]);
      expect(report.journalEntryCount).toBe(13);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("cancels a draft contract with reason and zero GL postings", async () => {
    const env = await createSimEnvironment([deferredRevenueManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        deferredRevenueManifest,
        {
          data: {
            contractRef: "DEF-2026-9002",
            customerName: "Cairn Networks LLC",
            billingCycle: "QUARTERLY",
            servicePeriodStart: "2026-10-01",
            servicePeriodEnd: "2026-12-31",
            currency: "USD",
            notes: "Customer deferred procurement to next fiscal year",
          },
          lines: {
            items: [
              {
                sku: "SAAS-STD-Q",
                description: "Standard Subscription (Q4 2026)",
                quantity: 1,
                unitPriceCents: 1_500_000,
              },
            ],
          },
        },
        billingOps,
      );

      // Unauthorized cancel attempt by treasurer must fail with RbacError
      await expect(
        executeTransition(env.db, deferredRevenueManifest, {
          recordId: draft.id,
          transitionId: "cancel",
          actor: treasurer,
          reason: "Attempted unauthorized cancel",
        }),
      ).rejects.toBeInstanceOf(RbacError);

      const cancelledRes = await executeTransition(env.db, deferredRevenueManifest, {
        recordId: draft.id,
        transitionId: "cancel",
        actor: billingOps,
        reason: "Order form withdrawn prior to customer wire payment",
      });
      expect(cancelledRes.record.state).toBe("cancelled");
      expect(cancelledRes.journalEntries).toHaveLength(0);

      const report = await assertKernelInvariants(env.db, [deferredRevenueManifest]);
      expect(report.journalEntryCount).toBe(0);
    } finally {
      await env.close();
    }
  });

  it("replays all seed contracts cleanly across recognized, collected, and draft states", async () => {
    const env = await createSimEnvironment([deferredRevenueManifest]);
    try {
      const finalStates: string[] = [];
      const amounts: number[] = [];

      for (const seed of DEFERRED_REVENUE_SEEDS) {
        const created = await createRecord(
          env.db,
          deferredRevenueManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          billingOps,
        );
        amounts.push(Number(created.record.data.amountCents));

        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, deferredRevenueManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(finalStates).toEqual(["recognized", "collected", "draft"]);
      expect(amounts).toEqual([4_200_000, 12_000_000, 9_600_000]);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1000")?.netBalanceCents).toBe(16_200_000);
      expect(byCode.get("2300")?.netBalanceCents).toBe(12_000_000);
      expect(byCode.get("4000")?.netBalanceCents).toBe(4_200_000);

      // def_seed_001: Q1 2026 (3 months) recognized ratably as 3 x $14,000
      expect(await recognitionAmounts(env, "def_seed_001")).toEqual([
        1_400_000, 1_400_000, 1_400_000,
      ]);

      const report = await assertKernelInvariants(env.db, [deferredRevenueManifest]);
      expect(report.journalEntryCount).toBe(5);
    } finally {
      await env.close();
    }
  });

  it("declares a monthly straight-line self-loop guarded on the service period", () => {
    const transition = deferredRevenueManifest.transitions.find((t) => t.id === "recognize_period");
    expect(transition).toBeDefined();
    expect(transition?.from).toEqual(["collected"]);
    expect(transition?.to).toBe("collected");
    expect(transition?.schedule).toEqual({ cadence: "monthly", completesTo: "recognized" });
    expect(transition?.guards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "field_present", field: "servicePeriodStart" }),
        expect.objectContaining({ type: "field_present", field: "servicePeriodEnd" }),
      ]),
    );
    const amounts = transition?.ledgerHooks.flatMap((h) => h.entries.map((e) => e.amount));
    expect(amounts).toEqual([
      {
        kind: "straight_line",
        totalField: "amountCents",
        startField: "servicePeriodStart",
        endField: "servicePeriodEnd",
      },
      {
        kind: "straight_line",
        totalField: "amountCents",
        startField: "servicePeriodStart",
        endField: "servicePeriodEnd",
      },
    ]);
    expect(deferredRevenueManifest.transitions.some((t) => t.id === "recognize_revenue")).toBe(
      false,
    );
    const collected = deferredRevenueManifest.states.find((s) => s.id === "collected");
    expect(collected?.editableFields).toEqual([]);
    expect(collected?.editableRelations).toEqual([]);
  });

  it("puts the rounding remainder on the final installment so the total is exact", async () => {
    const env = await createSimEnvironment([deferredRevenueManifest]);
    try {
      // $100,000.01 over 3 months -> 3,333,333 / 3,333,333 / 3,333,335
      const recordId = await createCollectedContract(env, {
        id: "def_round",
        amountCents: 10_000_001,
        start: "2027-01-01",
        end: "2027-03-31",
      });
      const states: string[] = [];
      for (const day of ["2027-01-31", "2027-02-28", "2027-03-31"]) {
        const res = await executeTransition(env.db, deferredRevenueManifest, {
          recordId,
          transitionId: "recognize_period",
          actor: revenueAccountant,
          postingDate: new Date(`${day}T12:00:00.000Z`),
        });
        states.push(res.record.state);
      }
      expect(states).toEqual(["collected", "collected", "recognized"]);
      expect(await recognitionAmounts(env, recordId)).toEqual([3_333_333, 3_333_333, 3_333_335]);

      const byCode = await balances(env);
      expect(byCode.get("2300")).toBe(0);
      expect(byCode.get("4000")).toBe(10_000_001);
      await assertKernelInvariants(env.db, [deferredRevenueManifest]);
    } finally {
      await env.close();
    }
  });

  it("raises SCHEDULE_COMPLETE once fully recognized when the schedule has no completesTo", async () => {
    // Same module with completesTo stripped: the record stays "collected" after the last
    // installment, so a further run must be refused rather than over-recognizing revenue.
    const openEnded: ModuleManifest = defineModule({
      ...deferredRevenueManifest,
      id: "deferred-revenue-open",
      tableName: "deferred_revenue_open",
      transitions: deferredRevenueManifest.transitions.map((t) =>
        t.id === "recognize_period" ? { ...t, schedule: { cadence: "monthly" as const } } : t,
      ),
    });
    const env = await createSimEnvironment([openEnded]);
    try {
      const { record } = await createRecord(
        env.db,
        openEnded,
        {
          id: "def_open",
          data: {
            contractRef: "DEF-OPEN",
            customerName: "Open Ended Co.",
            billingCycle: "QUARTERLY",
            servicePeriodStart: "2027-01-01",
            servicePeriodEnd: "2027-02-28",
            currency: "USD",
          },
          lines: {
            items: [{ sku: "S", description: "Sub", quantity: 1, unitPriceCents: 1_001 }],
          },
        },
        billingOps,
      );
      await executeTransition(env.db, openEnded, {
        recordId: record.id,
        transitionId: "collect_upfront",
        actor: treasurer,
      });
      const first = await executeTransition(env.db, openEnded, {
        recordId: record.id,
        transitionId: "recognize_period",
        actor: revenueAccountant,
      });
      expect(first.schedule).toMatchObject({ installmentCents: 500, completes: false });
      const second = await executeTransition(env.db, openEnded, {
        recordId: record.id,
        transitionId: "recognize_period",
        actor: revenueAccountant,
      });
      expect(second.schedule).toMatchObject({ installmentCents: 501, completes: true });
      expect(second.record.state).toBe("collected");

      const attempt = executeTransition(env.db, openEnded, {
        recordId: record.id,
        transitionId: "recognize_period",
        actor: revenueAccountant,
      });
      await expect(attempt).rejects.toBeInstanceOf(ScheduleCompleteError);
      await expect(attempt).rejects.toBeInstanceOf(GuardViolationError);
      await expect(attempt).rejects.toMatchObject({ code: "SCHEDULE_COMPLETE", statusCode: 422 });
      await assertKernelInvariants(env.db, [openEnded]);
    } finally {
      await env.close();
    }
  });

  it("runs scheduled recognition once per monthly fiscal period with RBAC, locks and idempotency", async () => {
    const env = await createSimEnvironment([deferredRevenueManifest]);
    try {
      await createMonthlyPeriods(env);
      const q1 = await createCollectedContract(env, {
        id: "def_a_q1",
        amountCents: 900_000,
        start: "2027-01-01",
        end: "2027-03-31",
      });
      const late = await createCollectedContract(env, {
        id: "def_b_late",
        amountCents: 200_000,
        start: "2027-02-01",
        end: "2027-03-31",
      });
      const run = (periodId: string, actor: Actor = revenueAccountant, dryRun = false) =>
        runScheduledTransitions(env.db, [deferredRevenueManifest], { periodId, actor, dryRun });

      // Treasurer cannot recognize revenue
      const forbidden = await run("p2027_01", treasurer);
      expect(forbidden.executed).toEqual([]);
      expect(forbidden.skipped.map((s) => s.reason)).toEqual(["forbidden", "forbidden"]);

      // Dry run previews without posting
      const dry = await run("p2027_01", revenueAccountant, true);
      expect(dry.executed).toEqual([
        expect.objectContaining({ recordId: q1, amountCents: 300_000, journalEntryId: null }),
      ]);
      expect(await recognitionAmounts(env, q1)).toEqual([]);

      const jan = await run("p2027_01");
      expect(jan.executed).toEqual([
        {
          moduleId: "deferred-revenue",
          recordId: q1,
          transitionId: "recognize_period",
          journalEntryId: expect.any(String),
          amountCents: 300_000,
          completed: false,
        },
      ]);
      expect(jan.skipped).toEqual([
        expect.objectContaining({ recordId: late, reason: "not_started" }),
      ]);

      // Idempotent re-run of January
      const janAgain = await run("p2027_01");
      expect(janAgain.executed).toEqual([]);
      expect(janAgain.skipped).toEqual([
        expect.objectContaining({ recordId: q1, reason: "already_posted_for_period" }),
        expect.objectContaining({ recordId: late, reason: "not_started" }),
      ]);

      // Locked February: runner skips, manual posting into the period is rejected
      await setFiscalPeriodStatus(env.db, "p2027_02", "locked", financeManager, "Month-end close");
      const febLocked = await run("p2027_02");
      expect(febLocked.executed).toEqual([]);
      expect(febLocked.skipped.map((s) => s.reason)).toEqual(["period_locked", "period_locked"]);
      await expect(
        executeTransition(env.db, deferredRevenueManifest, {
          recordId: q1,
          transitionId: "recognize_period",
          actor: revenueAccountant,
          postingDate: new Date("2027-02-15T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);
      await setFiscalPeriodStatus(env.db, "p2027_02", "open", financeManager, "Reopen");

      const feb = await run("p2027_02", financeManager);
      expect(feb.executed.map((i) => [i.recordId, i.amountCents, i.completed])).toEqual([
        [q1, 300_000, false],
        [late, 100_000, false],
      ]);

      const mar = await run("p2027_03");
      expect(mar.executed.map((i) => [i.recordId, i.amountCents, i.completed])).toEqual([
        [q1, 300_000, true],
        [late, 100_000, true],
      ]);
      expect((await getRecord(env.db, deferredRevenueManifest, q1)).state).toBe("recognized");
      expect((await getRecord(env.db, deferredRevenueManifest, late)).state).toBe("recognized");

      // Completed contracts are no longer considered
      const apr = await run("p2027_04");
      expect(apr.executed).toEqual([]);
      expect(apr.skipped).toEqual([]);

      const entries = await listJournalEntries(env.db, {
        moduleId: deferredRevenueManifest.id,
        recordId: q1,
      });
      expect(
        entries
          .filter((e) => e.entry.transitionId === "recognize_period")
          .map((e) => e.entry.postingDate.toISOString())
          .sort(),
      ).toEqual([
        "2027-01-31T23:59:59.999Z",
        "2027-02-28T23:59:59.999Z",
        "2027-03-31T23:59:59.999Z",
      ]);

      const byCode = await balances(env);
      expect(byCode.get("1000")).toBe(1_100_000);
      expect(byCode.get("2300")).toBe(0);
      expect(byCode.get("4000")).toBe(1_100_000);
      await assertKernelInvariants(env.db, [deferredRevenueManifest]);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(deferredRevenueManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261224,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
