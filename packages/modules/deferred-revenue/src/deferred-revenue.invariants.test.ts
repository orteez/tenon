import {
  type Actor,
  PeriodLockedError,
  RbacError,
  createRecord,
  executeTransition,
  getTrialBalance,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import {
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

describe("@tenon/module-deferred-revenue invariants", () => {
  it("completes draft -> collected -> recognized lifecycle with balanced double-entry GL postings", async () => {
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

      // Unauthorized recognition attempt by treasurer must fail with RbacError
      await expect(
        executeTransition(env.db, deferredRevenueManifest, {
          recordId: draft.id,
          transitionId: "recognize_revenue",
          actor: treasurer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Recognize revenue as revenue_accountant: DR 2300 / CR 4000
      const recognizedRes = await executeTransition(env.db, deferredRevenueManifest, {
        recordId: draft.id,
        transitionId: "recognize_revenue",
        actor: revenueAccountant,
        postingDate: new Date("2026-07-31T12:00:00.000Z"),
      });
      expect(recognizedRes.record.state).toBe("recognized");
      expect(recognizedRes.journalEntries).toHaveLength(1);

      const finalTb = await getTrialBalance(env.db);
      expect(finalTb.isBalanced).toBe(true);
      expect(finalTb.totalDebitCents).toBe(24_000_000);
      expect(finalTb.totalCreditCents).toBe(24_000_000);

      const finalByCode = new Map(finalTb.accounts.map((a) => [a.code, a]));
      expect(finalByCode.get("1000")?.netBalanceCents).toBe(12_000_000);
      expect(finalByCode.get("2300")?.netBalanceCents).toBe(0);
      expect(finalByCode.get("4000")?.netBalanceCents).toBe(12_000_000);

      const report = await assertKernelInvariants(env.db, [deferredRevenueManifest]);
      expect(report.journalEntryCount).toBe(2);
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

      const report = await assertKernelInvariants(env.db, [deferredRevenueManifest]);
      expect(report.journalEntryCount).toBe(3);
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
