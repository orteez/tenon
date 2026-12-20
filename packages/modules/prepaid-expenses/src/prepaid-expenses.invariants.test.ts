import {
  type Actor,
  GuardViolationError,
  InvalidStateTransitionError,
  PeriodLockedError,
  RbacError,
  ScheduleCompleteError,
  ValidationError,
  createFiscalPeriod,
  createRecord,
  executeTransition,
  getCashFlowStatement,
  getRecord,
  getTrialBalance,
  listJournalEntries,
  runScheduledTransitions,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import {
  type SimEnvironment,
  assertKernelInvariants,
  createSimEnvironment,
  runModuleFuzzSuite,
} from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";
import { prepaidExpensesManifest } from "./manifest.js";
import { PREPAID_EXPENSE_SEEDS } from "./seed.js";

const apClerk: Actor = { id: "u_ap_clerk", roles: ["ap_clerk"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };
const accountant: Actor = { id: "u_accountant", roles: ["accountant"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

const manifests = [prepaidExpensesManifest];

async function createPaidPrepaid(
  env: SimEnvironment,
  opts: {
    ref: string;
    unitPriceCents: number;
    coverageStart?: string;
    coverageEnd?: string;
  },
): Promise<string> {
  const data: Record<string, unknown> = {
    prepaidRef: opts.ref,
    vendorName: "Keystone Assurance Group",
    category: "INSURANCE",
    currency: "USD",
  };
  if (opts.coverageStart !== undefined) data.coverageStart = opts.coverageStart;
  if (opts.coverageEnd !== undefined) data.coverageEnd = opts.coverageEnd;
  const { record } = await createRecord(
    env.db,
    prepaidExpensesManifest,
    {
      data,
      lines: {
        items: [
          {
            sku: "INS-Q",
            description: "Quarterly Umbrella Policy Premium",
            quantity: 1,
            unitPriceCents: opts.unitPriceCents,
          },
        ],
      },
    },
    apClerk,
  );
  await executeTransition(env.db, prepaidExpensesManifest, {
    recordId: record.id,
    transitionId: "pay_upfront",
    actor: treasurer,
    postingDate: new Date("2026-12-15T12:00:00.000Z"),
  });
  return record.id;
}

async function amortizationDebits(env: SimEnvironment, recordId: string): Promise<number[]> {
  const entries = await listJournalEntries(env.db, {
    moduleId: prepaidExpensesManifest.id,
    recordId,
  });
  return entries
    .filter((e) => e.entry.transitionId === "amortize_period")
    .sort((a, b) => a.entry.postingDate.getTime() - b.entry.postingDate.getTime())
    .map((e) =>
      e.lines.filter((l) => l.side === "debit").reduce((sum, l) => sum + l.amountCents, 0),
    );
}

describe("@tenon/module-prepaid-expenses invariants", () => {
  it("completes draft -> prepaid -> 12 monthly installments -> amortized lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([prepaidExpensesManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        prepaidExpensesManifest,
        {
          data: {
            prepaidRef: "PPE-2026-9001",
            vendorName: "Summit Casualty Underwriters",
            category: "INSURANCE",
            coverageStart: "2026-07-01",
            coverageEnd: "2027-06-30",
            currency: "USD",
            notes: "Annual D&O and cyber liability policy prepaid in full",
          },
          lines: {
            items: [
              {
                sku: "INS-DO-YR",
                description: "Directors & Officers Liability — Annual Premium",
                quantity: 1,
                unitPriceCents: 1_200_000,
              },
              {
                sku: "INS-CYBER-YR",
                description: "Cyber Liability Rider — Annual Premium",
                quantity: 1,
                unitPriceCents: 300_000,
              },
            ],
          },
        },
        apClerk,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.amountCents).toBe(1_500_000);

      // Unauthorized payment attempt by ap_clerk must fail with RbacError
      await expect(
        executeTransition(env.db, prepaidExpensesManifest, {
          recordId: draft.id,
          transitionId: "pay_upfront",
          actor: apClerk,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Locking fiscal period must block upfront payment (posts DR 1400 / CR 1000)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, prepaidExpensesManifest, {
          recordId: draft.id,
          transitionId: "pay_upfront",
          actor: treasurer,
          postingDate: new Date("2026-07-01T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and pay upfront as treasurer: DR 1400 / CR 1000
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const prepaidRes = await executeTransition(env.db, prepaidExpensesManifest, {
        recordId: draft.id,
        transitionId: "pay_upfront",
        actor: treasurer,
        postingDate: new Date("2026-07-01T12:00:00.000Z"),
      });
      expect(prepaidRes.record.state).toBe("prepaid");
      expect(prepaidRes.journalEntries).toHaveLength(1);

      const midTb = await getTrialBalance(env.db);
      expect(midTb.isBalanced).toBe(true);
      const midByCode = new Map(midTb.accounts.map((a) => [a.code, a]));
      expect(midByCode.get("1000")?.netBalanceCents).toBe(-1_500_000);
      expect(midByCode.get("1400")?.netBalanceCents).toBe(1_500_000);
      expect(midByCode.get("6400")?.netBalanceCents ?? 0).toBe(0);

      // Prepayment is an operating cash outflow (1400 is not a 15xx PP&E account)
      const cashFlow = await getCashFlowStatement(env.db);
      expect(cashFlow.operatingActivities).toHaveLength(1);
      expect(cashFlow.operatingActivities[0]?.counterAccountCode).toBe("1400");
      expect(cashFlow.investingActivities).toHaveLength(0);
      expect(cashFlow.financingActivities).toHaveLength(0);
      expect(cashFlow.netOperatingCents).toBe(-1_500_000);
      expect(cashFlow.reconcilesWithBalanceSheet).toBe(true);

      // Unauthorized amortization attempt by treasurer must fail with RbacError
      await expect(
        executeTransition(env.db, prepaidExpensesManifest, {
          recordId: draft.id,
          transitionId: "amortize_period",
          actor: treasurer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Coverage 2026-07-01..2027-06-30 = 12 monthly installments of $1,250.00 (DR 6400 / CR 1400)
      const installments: number[] = [];
      for (let month = 0; month < 12; month += 1) {
        const res = await executeTransition(env.db, prepaidExpensesManifest, {
          recordId: draft.id,
          transitionId: "amortize_period",
          actor: month % 2 === 0 ? accountant : financeManager,
          postingDate: new Date(Date.UTC(2026, 6 + month + 1, 0, 12)),
        });
        expect(res.journalEntries).toHaveLength(1);
        expect(res.record.state).toBe(month === 11 ? "amortized" : "prepaid");
        installments.push(res.schedule?.installmentCents ?? -1);

        if (month === 5) {
          const halfTb = await getTrialBalance(env.db);
          const halfByCode = new Map(halfTb.accounts.map((a) => [a.code, a]));
          expect(halfByCode.get("1400")?.netBalanceCents).toBe(750_000);
          expect(halfByCode.get("6400")?.netBalanceCents).toBe(750_000);
        }
      }
      expect(installments).toEqual(Array.from({ length: 12 }, () => 125_000));

      const finalTb = await getTrialBalance(env.db);
      expect(finalTb.isBalanced).toBe(true);
      expect(finalTb.totalDebitCents).toBe(3_000_000);
      expect(finalTb.totalCreditCents).toBe(3_000_000);
      expect(await amortizationDebits(env, draft.id)).toHaveLength(12);

      const finalByCode = new Map(finalTb.accounts.map((a) => [a.code, a]));
      expect(finalByCode.get("1000")?.netBalanceCents).toBe(-1_500_000);
      expect(finalByCode.get("1400")?.netBalanceCents).toBe(0);
      expect(finalByCode.get("6400")?.netBalanceCents).toBe(1_500_000);

      // Amortization is non-cash: operating activities unchanged
      const finalCashFlow = await getCashFlowStatement(env.db);
      expect(finalCashFlow.operatingActivities).toHaveLength(1);
      expect(finalCashFlow.netCashChangeCents).toBe(-1_500_000);

      const report = await assertKernelInvariants(env.db, [prepaidExpensesManifest]);
      expect(report.journalEntryCount).toBe(13);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("rounds $1,000.00 over 3 months to 333.33 / 333.33 / 333.34, completes to amortized, then rejects further runs", async () => {
    const env = await createSimEnvironment(manifests);
    try {
      const recordId = await createPaidPrepaid(env, {
        ref: "PPE-2027-RND",
        unitPriceCents: 100_000,
        coverageStart: "2027-01-01",
        coverageEnd: "2027-03-31",
      });

      const results = [];
      for (const day of ["2027-01-31", "2027-02-28", "2027-03-31"]) {
        results.push(
          await executeTransition(env.db, prepaidExpensesManifest, {
            recordId,
            transitionId: "amortize_period",
            actor: accountant,
            postingDate: new Date(`${day}T12:00:00.000Z`),
          }),
        );
      }
      expect(results.map((r) => r.schedule?.installmentCents)).toEqual([33_333, 33_333, 33_334]);
      expect(results.map((r) => r.schedule?.completes)).toEqual([false, false, true]);
      expect(results.map((r) => r.record.state)).toEqual(["prepaid", "prepaid", "amortized"]);
      expect(await amortizationDebits(env, recordId)).toEqual([33_333, 33_333, 33_334]);

      // Record left the `from` state: a 4th installment is an invalid transition
      await expect(
        executeTransition(env.db, prepaidExpensesManifest, {
          recordId,
          transitionId: "amortize_period",
          actor: accountant,
          postingDate: new Date("2027-04-30T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(InvalidStateTransitionError);

      const tb = await getTrialBalance(env.db);
      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1400")?.netBalanceCents).toBe(0);
      expect(byCode.get("6400")?.netBalanceCents).toBe(100_000);

      await assertKernelInvariants(env.db, manifests);
    } finally {
      await env.close();
    }
  });

  it("raises SCHEDULE_COMPLETE when the installment schedule is exhausted but the record is still prepaid", async () => {
    // A completesTo-less variant of the manifest shows the SCHEDULE_COMPLETE guard behaviour.
    const openEnded = {
      ...prepaidExpensesManifest,
      transitions: prepaidExpensesManifest.transitions.map((t) =>
        t.id === "amortize_period" ? { ...t, schedule: { cadence: "monthly" as const } } : t,
      ),
    };
    const env = await createSimEnvironment([openEnded]);
    try {
      const { record } = await createRecord(
        env.db,
        openEnded,
        {
          data: {
            prepaidRef: "PPE-2027-DONE",
            vendorName: "Keystone Assurance Group",
            category: "INSURANCE",
            coverageStart: "2027-01-01",
            coverageEnd: "2027-02-28",
            currency: "USD",
          },
          lines: {
            items: [{ sku: "INS", description: "Premium", quantity: 1, unitPriceCents: 1_000 }],
          },
        },
        apClerk,
      );
      await executeTransition(env.db, openEnded, {
        recordId: record.id,
        transitionId: "pay_upfront",
        actor: treasurer,
      });
      for (let i = 0; i < 2; i += 1) {
        const res = await executeTransition(env.db, openEnded, {
          recordId: record.id,
          transitionId: "amortize_period",
          actor: accountant,
        });
        expect(res.schedule?.installmentCents).toBe(500);
        expect(res.record.state).toBe("prepaid");
      }
      const attempt = executeTransition(env.db, openEnded, {
        recordId: record.id,
        transitionId: "amortize_period",
        actor: accountant,
      });
      await expect(attempt).rejects.toBeInstanceOf(ScheduleCompleteError);
      await expect(attempt).rejects.toMatchObject({ code: "SCHEDULE_COMPLETE", statusCode: 422 });
      await assertKernelInvariants(env.db, [openEnded]);
    } finally {
      await env.close();
    }
  });

  it("runs scheduled amortization across 3 monthly fiscal periods idempotently, honouring locks and RBAC", async () => {
    const env = await createSimEnvironment(manifests);
    try {
      const periods = ["p2027_01", "p2027_02", "p2027_03"];
      for (const [idx, id] of periods.entries()) {
        await createFiscalPeriod(env.db, {
          id,
          name: `2027-0${idx + 1}`,
          startDate: new Date(Date.UTC(2027, idx, 1)),
          endDate: new Date(Date.UTC(2027, idx + 1, 0, 23, 59, 59, 999)),
        });
      }
      const recordId = await createPaidPrepaid(env, {
        ref: "PPE-2027-RUN",
        unitPriceCents: 100_000,
        coverageStart: "2027-01-01",
        coverageEnd: "2027-03-31",
      });
      const run = (periodId: string, actor: Actor = accountant) =>
        runScheduledTransitions(env.db, manifests, { periodId, actor });

      // RBAC: treasurer cannot amortize; skipped as forbidden, nothing posted
      const forbidden = await run("p2027_01", treasurer);
      expect(forbidden.executed).toEqual([]);
      expect(forbidden.skipped).toEqual([
        expect.objectContaining({ recordId, reason: "forbidden" }),
      ]);

      const jan = await run("p2027_01");
      expect(jan.executed).toEqual([
        expect.objectContaining({
          moduleId: "prepaid-expenses",
          recordId,
          transitionId: "amortize_period",
          amountCents: 33_333,
          completed: false,
        }),
      ]);
      const janAgain = await run("p2027_01");
      expect(janAgain.executed).toEqual([]);
      expect(janAgain.skipped).toEqual([
        expect.objectContaining({ recordId, reason: "already_posted_for_period" }),
      ]);

      // Period lock: February closed -> skipped as period_locked, then reopened and posted
      await setFiscalPeriodStatus(env.db, "p2027_02", "locked", financeManager, "Close");
      const febLocked = await run("p2027_02");
      expect(febLocked.executed).toEqual([]);
      expect(febLocked.skipped).toEqual([
        expect.objectContaining({ recordId, reason: "period_locked" }),
      ]);
      await setFiscalPeriodStatus(env.db, "p2027_02", "open", financeManager, "Reopen");
      const feb = await run("p2027_02", financeManager);
      expect(feb.executed[0]).toMatchObject({ amountCents: 33_333, completed: false });
      expect((await getRecord(env.db, prepaidExpensesManifest, recordId)).state).toBe("prepaid");

      const mar = await run("p2027_03");
      expect(mar.executed[0]).toMatchObject({ amountCents: 33_334, completed: true });
      expect((await getRecord(env.db, prepaidExpensesManifest, recordId)).state).toBe("amortized");

      const marAgain = await run("p2027_03");
      expect(marAgain.executed).toEqual([]);
      expect(marAgain.skipped).toEqual([]);

      expect(await amortizationDebits(env, recordId)).toEqual([33_333, 33_333, 33_334]);
      await assertKernelInvariants(env.db, manifests);
    } finally {
      await env.close();
    }
  });

  it("rejects missing coverage dates at capture and as an amortization guard violation", async () => {
    const env = await createSimEnvironment(manifests);
    try {
      // Coverage dates are required fields on the shipped manifest
      await expect(
        createPaidPrepaid(env, { ref: "PPE-2027-NODATE", unitPriceCents: 90_000 }),
      ).rejects.toBeInstanceOf(ValidationError);
    } finally {
      await env.close();
    }

    // Defense in depth: with optional dates, amortize_period's field_present guards still fire
    const optionalDates = {
      ...prepaidExpensesManifest,
      fields: prepaidExpensesManifest.fields.map((f) =>
        f.name === "coverageStart" || f.name === "coverageEnd" ? { ...f, required: false } : f,
      ),
    };
    const optEnv = await createSimEnvironment([optionalDates]);
    try {
      const { record } = await createRecord(
        optEnv.db,
        optionalDates,
        {
          data: {
            prepaidRef: "PPE-2027-NODATE",
            vendorName: "Keystone Assurance Group",
            category: "INSURANCE",
            currency: "USD",
          },
          lines: {
            items: [{ sku: "INS", description: "Premium", quantity: 1, unitPriceCents: 90_000 }],
          },
        },
        apClerk,
      );
      await executeTransition(optEnv.db, optionalDates, {
        recordId: record.id,
        transitionId: "pay_upfront",
        actor: treasurer,
      });
      await expect(
        executeTransition(optEnv.db, optionalDates, {
          recordId: record.id,
          transitionId: "amortize_period",
          actor: accountant,
        }),
      ).rejects.toBeInstanceOf(GuardViolationError);
      expect((await getRecord(optEnv.db, optionalDates, record.id)).state).toBe("prepaid");
      await assertKernelInvariants(optEnv.db, [optionalDates]);
    } finally {
      await optEnv.close();
    }
  });

  it("blocks a monthly installment while the fiscal period is locked", async () => {
    const env = await createSimEnvironment(manifests);
    try {
      const recordId = await createPaidPrepaid(env, {
        ref: "PPE-2027-LOCK",
        unitPriceCents: 60_000,
        coverageStart: "2027-01-01",
        coverageEnd: "2027-03-31",
      });
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, prepaidExpensesManifest, {
          recordId,
          transitionId: "amortize_period",
          actor: accountant,
          postingDate: new Date("2027-01-31T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");
      const res = await executeTransition(env.db, prepaidExpensesManifest, {
        recordId,
        transitionId: "amortize_period",
        actor: accountant,
        postingDate: new Date("2027-01-31T12:00:00.000Z"),
      });
      expect(res.schedule?.installmentCents).toBe(20_000);
      await assertKernelInvariants(env.db, manifests);
    } finally {
      await env.close();
    }
  });

  it("cancels a draft prepaid expense with reason and zero GL postings", async () => {
    const env = await createSimEnvironment([prepaidExpensesManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        prepaidExpensesManifest,
        {
          data: {
            prepaidRef: "PPE-2026-9002",
            vendorName: "Lattice Analytics Inc.",
            category: "SOFTWARE",
            coverageStart: "2026-10-01",
            coverageEnd: "2026-12-31",
            currency: "USD",
            notes: "Procurement switched to monthly billing instead of prepayment",
          },
          lines: {
            items: [
              {
                sku: "SAAS-BI-Q",
                description: "BI Platform Subscription (Q4 2026)",
                quantity: 1,
                unitPriceCents: 450_000,
              },
            ],
          },
        },
        apClerk,
      );

      // Unauthorized cancel attempt by treasurer must fail with RbacError
      await expect(
        executeTransition(env.db, prepaidExpensesManifest, {
          recordId: draft.id,
          transitionId: "cancel",
          actor: treasurer,
          reason: "Attempted unauthorized cancel",
        }),
      ).rejects.toBeInstanceOf(RbacError);

      const cancelledRes = await executeTransition(env.db, prepaidExpensesManifest, {
        recordId: draft.id,
        transitionId: "cancel",
        actor: apClerk,
        reason: "Vendor order form withdrawn prior to payment release",
      });
      expect(cancelledRes.record.state).toBe("cancelled");
      expect(cancelledRes.journalEntries).toHaveLength(0);

      const report = await assertKernelInvariants(env.db, [prepaidExpensesManifest]);
      expect(report.journalEntryCount).toBe(0);
    } finally {
      await env.close();
    }
  });

  it("replays all seed prepaids cleanly across amortized, prepaid, and draft states", async () => {
    const env = await createSimEnvironment([prepaidExpensesManifest]);
    try {
      const finalStates: string[] = [];
      const amounts: number[] = [];

      for (const seed of PREPAID_EXPENSE_SEEDS) {
        const created = await createRecord(
          env.db,
          prepaidExpensesManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          apClerk,
        );
        amounts.push(Number(created.record.data.amountCents));

        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, prepaidExpensesManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(finalStates).toEqual(["amortized", "prepaid", "draft"]);
      expect(amounts).toEqual([2_400_000, 3_600_000, 3_750_000]);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1000")?.netBalanceCents).toBe(-6_000_000);
      expect(byCode.get("1400")?.netBalanceCents).toBe(3_600_000);
      expect(byCode.get("6400")?.netBalanceCents).toBe(2_400_000);

      const insuranceDebits = await amortizationDebits(env, "ppe_seed_001");
      expect(insuranceDebits).toEqual(Array.from({ length: 6 }, () => 400_000));
      expect(await amortizationDebits(env, "ppe_seed_002")).toEqual([]);

      const report = await assertKernelInvariants(env.db, [prepaidExpensesManifest]);
      expect(report.journalEntryCount).toBe(8);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(prepaidExpensesManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261227,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
