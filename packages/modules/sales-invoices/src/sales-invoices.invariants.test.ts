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
import { salesInvoicesManifest } from "./manifest.js";
import { SALES_INVOICE_SEEDS } from "./seed.js";

const arClerk: Actor = { id: "u_ar_clerk", roles: ["ar_clerk"] };
const salesOps: Actor = { id: "u_sales_ops", roles: ["sales_ops"] };
const billingApprover: Actor = { id: "u_billing_approver", roles: ["billing_approver"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-sales-invoices invariants", () => {
  it("completes full order-to-cash lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([salesInvoicesManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        salesInvoicesManifest,
        {
          data: {
            invoiceNumber: "INV-2026-9001",
            customerName: "Meridian Logistics Group",
            customerCode: "CUST-108",
            department: "ENTERPRISE",
            currency: "USD",
            dueDate: "2026-08-01",
            paymentTerms: "NET_30",
            notes: "Q3 platform renewal",
          },
          lines: {
            items: [
              {
                sku: "ENT-PLAT-YR",
                description: "Enterprise Platform Annual Seat Pack",
                quantity: 10,
                unitPriceCents: 25_000,
              },
              {
                sku: "SUP-PREM-Q",
                description: "Priority Support Add-on",
                quantity: 5,
                unitPriceCents: 5_000,
              },
            ],
          },
        },
        arClerk,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalAmountCents).toBe(275_000);

      // Unauthorized issuance attempt by sales_ops must fail with RbacError
      await expect(
        executeTransition(env.db, salesInvoicesManifest, {
          recordId: draft.id,
          transitionId: "issue",
          actor: salesOps,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Locking fiscal period must block issuance (which posts DR 1200 / CR 4000)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, salesInvoicesManifest, {
          recordId: draft.id,
          transitionId: "issue",
          actor: arClerk,
          postingDate: new Date("2026-07-01T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and issue invoice
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const issueRes = await executeTransition(env.db, salesInvoicesManifest, {
        recordId: draft.id,
        transitionId: "issue",
        actor: arClerk,
        postingDate: new Date("2026-07-01T12:00:00.000Z"),
      });
      expect(issueRes.record.state).toBe("issued");
      expect(issueRes.journalEntries).toHaveLength(1);

      // Flag and resolve dispute without posting duplicate GL entries
      const disputeRes = await executeTransition(env.db, salesInvoicesManifest, {
        recordId: draft.id,
        transitionId: "flag_dispute",
        actor: salesOps,
        reason: "Customer verifying PO reference before wire release",
      });
      expect(disputeRes.record.state).toBe("disputed");
      expect(disputeRes.journalEntries).toHaveLength(0);

      const resolveRes = await executeTransition(env.db, salesInvoicesManifest, {
        recordId: draft.id,
        transitionId: "resolve_dispute",
        actor: billingApprover,
        reason: "Confirmed PO reference with customer AP team",
      });
      expect(resolveRes.record.state).toBe("issued");
      expect(resolveRes.journalEntries).toHaveLength(0);

      // Unauthorized payment recording by ar_clerk must fail with RbacError
      await expect(
        executeTransition(env.db, salesInvoicesManifest, {
          recordId: draft.id,
          transitionId: "record_payment",
          actor: arClerk,
          postingDate: new Date("2026-07-15T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Record payment as treasurer: DR 1000 Cash / CR 1200 AR
      const payRes = await executeTransition(env.db, salesInvoicesManifest, {
        recordId: draft.id,
        transitionId: "record_payment",
        actor: treasurer,
        postingDate: new Date("2026-07-15T12:00:00.000Z"),
      });
      expect(payRes.record.state).toBe("paid");
      expect(payRes.journalEntries).toHaveLength(1);

      // Trial Balance check: AR (1200) clears to 0; Cash (1000) = +275000; Revenue (4000) = +275000
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(275_000 * 2);
      expect(tb.totalCreditCents).toBe(275_000 * 2);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1200")?.netBalanceCents).toBe(0);
      expect(byCode.get("1000")?.netBalanceCents).toBe(275_000);
      expect(byCode.get("4000")?.netBalanceCents).toBe(275_000);

      const report = await assertKernelInvariants(env.db, [salesInvoicesManifest]);
      expect(report.journalEntryCount).toBe(2);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("replays all seed invoices cleanly across paid, issued, disputed, and draft states", async () => {
    const env = await createSimEnvironment([salesInvoicesManifest]);
    try {
      const finalStates: string[] = [];
      for (const seed of SALES_INVOICE_SEEDS) {
        const created = await createRecord(
          env.db,
          salesInvoicesManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          arClerk,
        );
        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, salesInvoicesManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(finalStates).toEqual(["paid", "issued", "disputed", "draft"]);
      await assertKernelInvariants(env.db, [salesInvoicesManifest]);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(salesInvoicesManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261218,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
