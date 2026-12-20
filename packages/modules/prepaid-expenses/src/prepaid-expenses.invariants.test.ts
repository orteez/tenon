import {
  type Actor,
  PeriodLockedError,
  RbacError,
  createRecord,
  executeTransition,
  getCashFlowStatement,
  getTrialBalance,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import {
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

describe("@tenon/module-prepaid-expenses invariants", () => {
  it("completes draft -> prepaid -> amortized lifecycle with balanced double-entry GL postings", async () => {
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
          transitionId: "amortize",
          actor: treasurer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Amortize as accountant: DR 6400 / CR 1400
      const amortizedRes = await executeTransition(env.db, prepaidExpensesManifest, {
        recordId: draft.id,
        transitionId: "amortize",
        actor: accountant,
        postingDate: new Date("2026-07-31T12:00:00.000Z"),
      });
      expect(amortizedRes.record.state).toBe("amortized");
      expect(amortizedRes.journalEntries).toHaveLength(1);

      const finalTb = await getTrialBalance(env.db);
      expect(finalTb.isBalanced).toBe(true);
      expect(finalTb.totalDebitCents).toBe(3_000_000);
      expect(finalTb.totalCreditCents).toBe(3_000_000);

      const finalByCode = new Map(finalTb.accounts.map((a) => [a.code, a]));
      expect(finalByCode.get("1000")?.netBalanceCents).toBe(-1_500_000);
      expect(finalByCode.get("1400")?.netBalanceCents).toBe(0);
      expect(finalByCode.get("6400")?.netBalanceCents).toBe(1_500_000);

      // Amortization is non-cash: operating activities unchanged
      const finalCashFlow = await getCashFlowStatement(env.db);
      expect(finalCashFlow.operatingActivities).toHaveLength(1);
      expect(finalCashFlow.netCashChangeCents).toBe(-1_500_000);

      const report = await assertKernelInvariants(env.db, [prepaidExpensesManifest]);
      expect(report.journalEntryCount).toBe(2);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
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

      const report = await assertKernelInvariants(env.db, [prepaidExpensesManifest]);
      expect(report.journalEntryCount).toBe(3);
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
