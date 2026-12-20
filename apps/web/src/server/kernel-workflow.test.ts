import { createKernelApp, createRecord, executeTransition } from "@tenon/kernel";
import type { ModuleManifest, RecordData, RecordLines } from "@tenon/manifest-sdk";
import {
  CAPITAL_CONTRIBUTION_SEEDS,
  capitalContributionsManifest,
} from "@tenon/module-capital-contributions";
import { DEFERRED_REVENUE_SEEDS, deferredRevenueManifest } from "@tenon/module-deferred-revenue";
import { EXPENSE_REPORT_SEEDS, expenseReportsManifest } from "@tenon/module-expense-reports";
import { FIXED_ASSET_SEEDS, fixedAssetsManifest } from "@tenon/module-fixed-assets";
import {
  INVENTORY_ADJUSTMENT_SEEDS,
  inventoryAdjustmentsManifest,
} from "@tenon/module-inventory-adjustments";
import { NOTES_PAYABLE_SEEDS, notesPayableManifest } from "@tenon/module-notes-payable";
import { PAYROLL_RUN_SEEDS, payrollRunsManifest } from "@tenon/module-payroll-runs";
import { PREPAID_EXPENSE_SEEDS, prepaidExpensesManifest } from "@tenon/module-prepaid-expenses";
import { PURCHASE_ORDER_SEEDS, purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { SALES_INVOICE_SEEDS, salesInvoicesManifest } from "@tenon/module-sales-invoices";
import { VENDOR_CREDIT_SEEDS, vendorCreditsManifest } from "@tenon/module-vendor-credits";
import { assertKernelInvariants, createSimEnvironment } from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";

interface GenericSeed {
  id: string;
  data: RecordData;
  lines: RecordLines;
  targetTransitions: Array<{
    transitionId: string;
    actorId: string;
    actorRoles: string[];
    reason?: string;
  }>;
}

async function seedAll(
  db: Awaited<ReturnType<typeof createSimEnvironment>>["db"],
  manifest: ModuleManifest,
  seeds: readonly GenericSeed[],
  creator: { id: string; roles: string[] },
): Promise<void> {
  for (const seed of seeds) {
    await createRecord(db, manifest, { id: seed.id, data: seed.data, lines: seed.lines }, creator);
    for (const step of seed.targetTransitions) {
      await executeTransition(db, manifest, {
        recordId: seed.id,
        transitionId: step.transitionId,
        actor: { id: step.actorId, roles: step.actorRoles },
        reason: step.reason,
      });
    }
  }
}

describe("apps/web seeded kernel API workflow", () => {
  it("loads all seeded POs, enforces period lock & RBAC, and posts balanced GL entries", async () => {
    const env = await createSimEnvironment([purchaseOrdersManifest]);
    try {
      await seedAll(env.db, purchaseOrdersManifest, PURCHASE_ORDER_SEEDS, {
        id: "actor_buyer",
        roles: ["buyer"],
      });

      const app = createKernelApp({
        db: env.db,
        manifests: [purchaseOrdersManifest],
        defaultActor: { id: "actor_finance_manager", roles: ["finance_manager"] },
      });

      const financeHeaders = {
        "content-type": "application/json",
        "x-tenon-actor-id": "actor_finance_manager",
        "x-tenon-actor-roles": "finance_manager",
      };

      for (const seed of PURCHASE_ORDER_SEEDS) {
        const res = await app.request(`/api/modules/purchase-orders/records/${seed.id}`, {
          headers: financeHeaders,
        });
        expect(res.status).toBe(200);
      }

      const approveRes = await app.request(
        "/api/modules/purchase-orders/records/po_seed_003/transitions/approve",
        { method: "POST", headers: financeHeaders, body: JSON.stringify({}) },
      );
      expect(approveRes.status).toBe(200);

      const lockRes = await app.request(`/api/periods/${env.defaultPeriodId}`, {
        method: "PATCH",
        headers: financeHeaders,
        body: JSON.stringify({ status: "locked" }),
      });
      expect(lockRes.status).toBe(200);

      const blockedReceive = await app.request(
        "/api/modules/purchase-orders/records/po_seed_003/transitions/receive",
        { method: "POST", headers: financeHeaders, body: JSON.stringify({}) },
      );
      expect(blockedReceive.status).toBe(423);
      const blockedJson = (await blockedReceive.json()) as { error: { code: string } };
      expect(blockedJson.error.code).toBe("PERIOD_LOCKED");

      await app.request(`/api/periods/${env.defaultPeriodId}`, {
        method: "PATCH",
        headers: financeHeaders,
        body: JSON.stringify({ status: "open" }),
      });

      const receiveRes = await app.request(
        "/api/modules/purchase-orders/records/po_seed_003/transitions/receive",
        { method: "POST", headers: financeHeaders, body: JSON.stringify({}) },
      );
      expect(receiveRes.status).toBe(200);

      const guestRes = await app.request("/api/modules/purchase-orders/records", {
        headers: { "x-tenon-actor-id": "actor_guest", "x-tenon-actor-roles": "guest" },
      });
      expect(guestRes.status).toBe(403);

      const tbRes = await app.request("/api/ledger/trial-balance", { headers: financeHeaders });
      expect(tbRes.status).toBe(200);
      const tb = (await tbRes.json()) as {
        isBalanced: boolean;
        totalDebitCents: number;
        totalCreditCents: number;
      };
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(tb.totalCreditCents);
      expect(tb.totalDebitCents).toBeGreaterThan(2_743_000);

      await assertKernelInvariants(env.db, [purchaseOrdersManifest]);
    } finally {
      await env.close();
    }
  });

  it("runs all 11 seeded ERP modules with reconciled three-statement financials, reversals, outbox dispatch, and permanent period close", async () => {
    const manifests: ModuleManifest[] = [
      purchaseOrdersManifest,
      salesInvoicesManifest,
      inventoryAdjustmentsManifest,
      expenseReportsManifest,
      payrollRunsManifest,
      capitalContributionsManifest,
      fixedAssetsManifest,
      deferredRevenueManifest,
      vendorCreditsManifest,
      notesPayableManifest,
      prepaidExpensesManifest,
    ];
    const env = await createSimEnvironment(manifests);
    try {
      await seedAll(env.db, capitalContributionsManifest, CAPITAL_CONTRIBUTION_SEEDS, {
        id: "actor_legal_counsel",
        roles: ["legal_counsel"],
      });
      await seedAll(env.db, fixedAssetsManifest, FIXED_ASSET_SEEDS, {
        id: "actor_asset_custodian",
        roles: ["asset_custodian"],
      });
      await seedAll(env.db, purchaseOrdersManifest, PURCHASE_ORDER_SEEDS, {
        id: "actor_buyer",
        roles: ["buyer"],
      });
      await seedAll(env.db, salesInvoicesManifest, SALES_INVOICE_SEEDS, {
        id: "actor_ar_clerk",
        roles: ["ar_clerk"],
      });
      await seedAll(env.db, inventoryAdjustmentsManifest, INVENTORY_ADJUSTMENT_SEEDS, {
        id: "actor_warehouse",
        roles: ["warehouse"],
      });
      await seedAll(env.db, expenseReportsManifest, EXPENSE_REPORT_SEEDS, {
        id: "actor_employee",
        roles: ["employee"],
      });
      await seedAll(env.db, payrollRunsManifest, PAYROLL_RUN_SEEDS, {
        id: "actor_payroll_clerk",
        roles: ["payroll_clerk"],
      });
      await seedAll(env.db, deferredRevenueManifest, DEFERRED_REVENUE_SEEDS, {
        id: "actor_billing_ops",
        roles: ["billing_ops"],
      });
      await seedAll(env.db, vendorCreditsManifest, VENDOR_CREDIT_SEEDS, {
        id: "actor_ap_clerk",
        roles: ["ap_clerk"],
      });
      await seedAll(env.db, notesPayableManifest, NOTES_PAYABLE_SEEDS, {
        id: "actor_loan_officer",
        roles: ["loan_officer"],
      });
      await seedAll(env.db, prepaidExpensesManifest, PREPAID_EXPENSE_SEEDS, {
        id: "actor_ap_clerk",
        roles: ["ap_clerk"],
      });

      const app = createKernelApp({
        db: env.db,
        manifests,
        defaultActor: { id: "actor_finance_manager", roles: ["finance_manager"] },
      });

      const financeHeaders = {
        "content-type": "application/json",
        "x-tenon-actor-id": "actor_finance_manager",
        "x-tenon-actor-roles": "finance_manager",
      };

      // 1. Live three-statement financial package verifies Assets === Liabilities + Equity + Net Income and cash flow reconciliation
      const stRes = await app.request("/api/ledger/statements", { headers: financeHeaders });
      expect(stRes.status).toBe(200);
      const st = (await stRes.json()) as {
        balanceSheet: {
          equationHolds: boolean;
          totalEquityCents: number;
          assetAccounts: Array<{ code: string; balanceCents: number }>;
        };
        cashFlowStatement?: {
          reconcilesWithBalanceSheet: boolean;
          endingCashCents: number;
          balanceSheetCashCents: number;
        };
      };
      expect(st.balanceSheet.equationHolds).toBe(true);
      expect(st.balanceSheet.totalEquityCents).toBe(10_000_000); // $100,000 opening equity
      const cash = st.balanceSheet.assetAccounts.find((a) => a.code === "1000");
      const accumDepr = st.balanceSheet.assetAccounts.find((a) => a.code === "1510");
      expect(cash?.balanceCents).toBeGreaterThan(0);
      expect(accumDepr?.balanceCents).toBeLessThan(0); // contra-asset reduces Total Assets
      expect(st.cashFlowStatement?.reconcilesWithBalanceSheet).toBe(true);
      expect(st.cashFlowStatement?.endingCashCents).toBe(cash?.balanceCents);

      // 2. Direct Cash Flow endpoint reconciles with Balance Sheet cash
      const cfRes = await app.request("/api/ledger/cash-flow", { headers: financeHeaders });
      expect(cfRes.status).toBe(200);
      const cf = (await cfRes.json()) as {
        reconcilesWithBalanceSheet: boolean;
        endingCashCents: number;
        balanceSheetCashCents: number;
        netFinancingCents: number;
        netInvestingCents: number;
      };
      expect(cf.reconcilesWithBalanceSheet).toBe(true);
      expect(cf.endingCashCents).toBe(cf.balanceSheetCashCents);
      expect(cf.netFinancingCents).toBe(35_000_000); // $100k capital contributions + $250k net notes payable principal (24xx → financing)
      expect(cf.netInvestingCents).toBeLessThan(0); // fixed assets capitalized

      // 3. Reverse a posted journal entry via HTTP and verify double-reversal is rejected
      const entriesRes = await app.request("/api/ledger/entries", { headers: financeHeaders });
      const { entries } = (await entriesRes.json()) as {
        entries: Array<{ entry: { id: string } }>;
      };
      const targetId = entries[0]?.entry.id;
      expect(targetId).toBeDefined();

      const revRes = await app.request(`/api/ledger/entries/${String(targetId)}/reverse`, {
        method: "POST",
        headers: financeHeaders,
        body: JSON.stringify({ reason: "Duplicate accrual correction test" }),
      });
      expect(revRes.status).toBe(201);

      const doubleRevRes = await app.request(`/api/ledger/entries/${String(targetId)}/reverse`, {
        method: "POST",
        headers: financeHeaders,
        body: JSON.stringify({ reason: "Second attempt must fail" }),
      });
      expect(doubleRevRes.status).toBe(409);

      // 4. Dispatch all pending outbox events via HTTP
      const dispatchRes = await app.request("/api/outbox/dispatch", {
        method: "POST",
        headers: financeHeaders,
        body: JSON.stringify({}),
      });
      expect(dispatchRes.status).toBe(200);
      const dispatchSummary = (await dispatchRes.json()) as {
        dispatched: number;
        failed: number;
      };
      expect(dispatchSummary.dispatched).toBeGreaterThan(30);
      expect(dispatchSummary.failed).toBe(0);

      // 5. Permanent period close seals period and blocks subsequent ledger postings with 423
      const closeRes = await app.request(`/api/periods/${env.defaultPeriodId}/close`, {
        method: "POST",
        headers: financeHeaders,
        body: JSON.stringify({ reason: "Year-end close test" }),
      });
      expect(closeRes.status).toBe(200);
      const closeJson = (await closeRes.json()) as { period: { status: string } };
      expect(closeJson.period.status).toBe("closed");

      const blockedPost = await app.request(
        "/api/modules/vendor-credits/records/vc_seed_001/transitions/apply_credit",
        {
          method: "POST",
          headers: financeHeaders,
          body: JSON.stringify({ reason: "Attempt after close" }),
        },
      );
      expect(blockedPost.status).toBe(423);

      await assertKernelInvariants(env.db, manifests);
    } finally {
      await env.close();
    }
  });
});
