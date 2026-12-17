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
import { purchaseOrdersManifest } from "./manifest.js";

const buyer: Actor = { id: "u_buyer", roles: ["buyer"] };
const approver: Actor = { id: "u_approver", roles: ["approver"] };
const warehouse: Actor = { id: "u_warehouse", roles: ["warehouse"] };
const apClerk: Actor = { id: "u_ap", roles: ["ap_clerk"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };

describe("@tenon/module-purchase-orders invariants", () => {
  it("completes full procure-to-pay lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([purchaseOrdersManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        purchaseOrdersManifest,
        {
          data: {
            poNumber: "PO-2026-9001",
            vendorName: "Acme Steel",
            vendorCode: "VEND-001",
            costCenter: "MANUFACTURING",
            currency: "USD",
            expectedDeliveryDate: "2026-07-01",
            paymentTerms: "NET_30",
            notes: "Q3 steel plates",
          },
          lines: {
            items: [
              {
                sku: "STL-10",
                description: "10mm Steel Plate",
                quantity: 10,
                unitPriceCents: 15000,
              },
              { sku: "BLT-M8", description: "M8 Anchor Bolts", quantity: 100, unitPriceCents: 250 },
            ],
          },
        },
        buyer,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalAmountCents).toBe(175_000);

      // Unauthorized approval attempt by buyer must fail with RbacError
      await expect(
        executeTransition(env.db, purchaseOrdersManifest, {
          recordId: draft.id,
          transitionId: "approve",
          actor: buyer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      await executeTransition(env.db, purchaseOrdersManifest, {
        recordId: draft.id,
        transitionId: "submit",
        actor: buyer,
      });

      await executeTransition(env.db, purchaseOrdersManifest, {
        recordId: draft.id,
        transitionId: "approve",
        actor: approver,
      });

      // Locking fiscal period must block goods receipt (which posts to GL)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", approver, "Close");
      await expect(
        executeTransition(env.db, purchaseOrdersManifest, {
          recordId: draft.id,
          transitionId: "receive",
          actor: warehouse,
          postingDate: new Date("2026-07-01T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and complete Receive -> Bill -> Pay
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", approver, "Reopen");

      const receiveRes = await executeTransition(env.db, purchaseOrdersManifest, {
        recordId: draft.id,
        transitionId: "receive",
        actor: warehouse,
        postingDate: new Date("2026-07-01T12:00:00.000Z"),
      });
      expect(receiveRes.journalEntries).toHaveLength(1);

      const billRes = await executeTransition(env.db, purchaseOrdersManifest, {
        recordId: draft.id,
        transitionId: "bill",
        actor: apClerk,
        postingDate: new Date("2026-07-02T12:00:00.000Z"),
      });
      expect(billRes.journalEntries).toHaveLength(1);

      const payRes = await executeTransition(env.db, purchaseOrdersManifest, {
        recordId: draft.id,
        transitionId: "pay",
        actor: treasurer,
        postingDate: new Date("2026-07-10T12:00:00.000Z"),
      });
      expect(payRes.record.state).toBe("paid");
      expect(payRes.journalEntries).toHaveLength(1);

      // Trial Balance check: GRNI (2110) and AP (2100) net to 0; Inventory (1300) = +175000; Cash (1000) = -175000
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(175_000 * 3);
      expect(tb.totalCreditCents).toBe(175_000 * 3);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1300")?.netBalanceCents).toBe(175_000);
      expect(byCode.get("2110")?.netBalanceCents).toBe(0);
      expect(byCode.get("2100")?.netBalanceCents).toBe(0);
      expect(byCode.get("1000")?.netBalanceCents).toBe(-175_000);

      const report = await assertKernelInvariants(env.db, [purchaseOrdersManifest]);
      expect(report.journalEntryCount).toBe(3);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(purchaseOrdersManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261217,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
