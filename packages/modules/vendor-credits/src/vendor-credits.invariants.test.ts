import {
  type Actor,
  PeriodLockedError,
  RbacError,
  createRecord,
  executeTransition,
  getFinancialStatements,
  getTrialBalance,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import {
  assertKernelInvariants,
  createSimEnvironment,
  runModuleFuzzSuite,
} from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";
import { vendorCreditsManifest } from "./manifest.js";
import { VENDOR_CREDIT_SEEDS } from "./seed.js";

const apClerk: Actor = { id: "u_ap_clerk", roles: ["ap_clerk"] };
const approver: Actor = { id: "u_approver", roles: ["approver"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-vendor-credits invariants", () => {
  it("completes draft -> pending_approval -> draft -> pending_approval -> applied lifecycle with balanced GL postings", async () => {
    const env = await createSimEnvironment([vendorCreditsManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        vendorCreditsManifest,
        {
          data: {
            creditMemoRef: "VCM-2026-9001",
            vendorName: "Acme Industrial Supply",
            poReference: "PO-2026-9010",
            reason: "DEFECTIVE_RETURN",
            creditDate: "2026-07-10",
            currency: "USD",
            notes: "RMA-9910 defective housing return",
          },
          lines: {
            items: [
              {
                sku: "ALU-HSG-400",
                description: "CNC Machined Aluminum Housing",
                quantity: 4,
                unitCreditCents: 18_500,
              },
              {
                sku: "GSK-SIL-012",
                description: "IP67 Silicone Gasket",
                quantity: 10,
                unitCreditCents: 1_200,
              },
            ],
          },
        },
        apClerk,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalCreditCents).toBe(86_000);

      // Approver cannot submit a draft credit memo
      await expect(
        executeTransition(env.db, vendorCreditsManifest, {
          recordId: draft.id,
          transitionId: "submit",
          actor: approver,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Submit draft -> pending_approval
      const firstSubmit = await executeTransition(env.db, vendorCreditsManifest, {
        recordId: draft.id,
        transitionId: "submit",
        actor: apClerk,
      });
      expect(firstSubmit.record.state).toBe("pending_approval");
      expect(firstSubmit.journalEntries).toHaveLength(0);

      // AP clerk cannot return_draft or apply_credit
      await expect(
        executeTransition(env.db, vendorCreditsManifest, {
          recordId: draft.id,
          transitionId: "return_draft",
          actor: apClerk,
          reason: "Unauthorized return attempt",
        }),
      ).rejects.toBeInstanceOf(RbacError);

      await expect(
        executeTransition(env.db, vendorCreditsManifest, {
          recordId: draft.id,
          transitionId: "apply_credit",
          actor: apClerk,
          postingDate: new Date("2026-07-10T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Return pending_approval -> draft with reason
      const returned = await executeTransition(env.db, vendorCreditsManifest, {
        recordId: draft.id,
        transitionId: "return_draft",
        actor: approver,
        reason: "Attach signed carrier return receipt",
      });
      expect(returned.record.state).toBe("draft");
      expect(returned.journalEntries).toHaveLength(0);

      // Re-submit draft -> pending_approval
      const secondSubmit = await executeTransition(env.db, vendorCreditsManifest, {
        recordId: draft.id,
        transitionId: "submit",
        actor: apClerk,
      });
      expect(secondSubmit.record.state).toBe("pending_approval");
      expect(secondSubmit.journalEntries).toHaveLength(0);

      // Locked fiscal period blocks apply_credit (posts DR 2100 / CR 1300)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, vendorCreditsManifest, {
          recordId: draft.id,
          transitionId: "apply_credit",
          actor: approver,
          postingDate: new Date("2026-07-10T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and apply credit: DR 2100 Accounts Payable / CR 1300 Inventory
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");
      const applied = await executeTransition(env.db, vendorCreditsManifest, {
        recordId: draft.id,
        transitionId: "apply_credit",
        actor: approver,
        postingDate: new Date("2026-07-10T12:00:00.000Z"),
      });
      expect(applied.record.state).toBe("applied");
      expect(applied.journalEntries).toHaveLength(1);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(86_000);
      expect(tb.totalCreditCents).toBe(86_000);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("2100")?.debitCents).toBe(86_000);
      expect(byCode.get("2100")?.creditCents).toBe(0);
      expect(byCode.get("2100")?.netBalanceCents).toBe(-86_000);
      expect(byCode.get("1300")?.debitCents).toBe(0);
      expect(byCode.get("1300")?.creditCents).toBe(86_000);
      expect(byCode.get("1300")?.netBalanceCents).toBe(-86_000);

      const statements = await getFinancialStatements(env.db);
      expect(statements.balanceSheet.equationHolds).toBe(true);

      const report = await assertKernelInvariants(env.db, [vendorCreditsManifest]);
      expect(report.journalEntryCount).toBe(1);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("voids a draft vendor credit with reason and zero GL impact", async () => {
    const env = await createSimEnvironment([vendorCreditsManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        vendorCreditsManifest,
        {
          data: {
            creditMemoRef: "VCM-2026-9002",
            vendorName: "Pacific Precision Fasteners",
            poReference: "PO-2026-9022",
            reason: "OVERBILLING_ADJUSTMENT",
            creditDate: "2026-07-15",
            currency: "USD",
            notes: "Duplicate vendor credit entry",
          },
          lines: {
            items: [
              {
                sku: "FST-SS-M8",
                description: "316 Stainless M8 Socket Head Cap Screw",
                quantity: 2,
                unitCreditCents: 9_500,
              },
            ],
          },
        },
        apClerk,
      );

      // Approver cannot void a draft credit memo
      await expect(
        executeTransition(env.db, vendorCreditsManifest, {
          recordId: draft.id,
          transitionId: "void_credit",
          actor: approver,
          reason: "Unauthorized void attempt",
        }),
      ).rejects.toBeInstanceOf(RbacError);

      const voided = await executeTransition(env.db, vendorCreditsManifest, {
        recordId: draft.id,
        transitionId: "void_credit",
        actor: apClerk,
        reason: "Duplicate credit memo entered against PO-2026-9022",
      });
      expect(voided.record.state).toBe("voided");
      expect(voided.journalEntries).toHaveLength(0);

      const report = await assertKernelInvariants(env.db, [vendorCreditsManifest]);
      expect(report.journalEntryCount).toBe(0);
      expect(report.globalDebitCents).toBe(0);
      expect(report.globalCreditCents).toBe(0);
    } finally {
      await env.close();
    }
  });

  it("replays all seed vendor credits cleanly across pending_approval and draft states", async () => {
    const env = await createSimEnvironment([vendorCreditsManifest]);
    try {
      const finalStates: string[] = [];
      const totals: number[] = [];

      for (const seed of VENDOR_CREDIT_SEEDS) {
        const created = await createRecord(
          env.db,
          vendorCreditsManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          apClerk,
        );
        totals.push(Number(created.record.data.totalCreditCents));
        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, vendorCreditsManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(totals).toEqual([86_000, 28_500]);
      expect(finalStates).toEqual(["pending_approval", "draft"]);

      const statements = await getFinancialStatements(env.db);
      expect(statements.balanceSheet.equationHolds).toBe(true);
      await assertKernelInvariants(env.db, [vendorCreditsManifest]);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(vendorCreditsManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261225,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
