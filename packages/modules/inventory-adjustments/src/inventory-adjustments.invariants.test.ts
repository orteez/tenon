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
import { inventoryAdjustmentsManifest } from "./manifest.js";

const warehouse: Actor = { id: "u_warehouse", roles: ["warehouse"] };
const auditor: Actor = { id: "u_auditor", roles: ["inventory_auditor"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-inventory-adjustments invariants", () => {
  it("completes full write-off lifecycle with balanced DR 5200 / CR 1300 GL posting, RBAC, and period lock", async () => {
    const env = await createSimEnvironment([inventoryAdjustmentsManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        inventoryAdjustmentsManifest,
        {
          data: {
            adjustmentNumber: "ADJ-2026-9001",
            warehouseCode: "WH_WEST",
            reasonCategory: "CYCLE_COUNT_SHRINKAGE",
            adjustmentDate: "2026-07-15",
            currency: "USD",
            notes: "Cycle-count bin reconciliation variance",
          },
          lines: {
            items: [
              {
                sku: "ALU-HSG-400",
                description: "CNC Machined 6061 Aluminum Housing",
                quantityRemoved: 10,
                unitCostCents: 4250,
              },
              {
                sku: "GSK-SIL-012",
                description: "IP67 Silicone Perimeter Gasket",
                quantityRemoved: 20,
                unitCostCents: 375,
              },
            ],
          },
        },
        warehouse,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalValueCents).toBe(50_000);

      // Inventory auditor cannot submit a draft (only warehouse or finance_manager)
      await expect(
        executeTransition(env.db, inventoryAdjustmentsManifest, {
          recordId: draft.id,
          transitionId: "submit_review",
          actor: auditor,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      const submitted = await executeTransition(env.db, inventoryAdjustmentsManifest, {
        recordId: draft.id,
        transitionId: "submit_review",
        actor: warehouse,
      });
      expect(submitted.record.state).toBe("pending_review");

      // Warehouse specialist cannot post write-off (requires inventory_auditor or finance_manager)
      await expect(
        executeTransition(env.db, inventoryAdjustmentsManifest, {
          recordId: draft.id,
          transitionId: "post_writeoff",
          actor: warehouse,
          postingDate: new Date("2026-07-15T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Locking fiscal period must block write-off posting (which posts to GL)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, inventoryAdjustmentsManifest, {
          recordId: draft.id,
          transitionId: "post_writeoff",
          actor: auditor,
          postingDate: new Date("2026-07-15T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and post write-off
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const posted = await executeTransition(env.db, inventoryAdjustmentsManifest, {
        recordId: draft.id,
        transitionId: "post_writeoff",
        actor: auditor,
        postingDate: new Date("2026-07-15T12:00:00.000Z"),
      });
      expect(posted.record.state).toBe("posted");
      expect(posted.journalEntries).toHaveLength(1);

      // Trial Balance check: DR 5200 (+50_000) / CR 1300 (-50_000)
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(50_000);
      expect(tb.totalCreditCents).toBe(50_000);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("5200")?.debitCents).toBe(50_000);
      expect(byCode.get("5200")?.creditCents).toBe(0);
      expect(byCode.get("5200")?.netBalanceCents).toBe(50_000);
      expect(byCode.get("1300")?.debitCents).toBe(0);
      expect(byCode.get("1300")?.creditCents).toBe(50_000);
      expect(byCode.get("1300")?.netBalanceCents).toBe(-50_000);

      const report = await assertKernelInvariants(env.db, [inventoryAdjustmentsManifest]);
      expect(report.journalEntryCount).toBe(1);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(inventoryAdjustmentsManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261219,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
