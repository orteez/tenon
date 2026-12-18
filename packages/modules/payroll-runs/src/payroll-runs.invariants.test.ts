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
import { payrollRunsManifest } from "./manifest.js";
import { PAYROLL_RUN_SEEDS } from "./seed.js";

const payrollClerk: Actor = { id: "u_payroll_clerk", roles: ["payroll_clerk"] };
const cfo: Actor = { id: "u_cfo", roles: ["cfo"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-payroll-runs invariants", () => {
  it("completes full payroll lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([payrollRunsManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        payrollRunsManifest,
        {
          data: {
            runNumber: "PAY-2026-9001",
            payPeriodLabel: "2026-07 Biweekly #1",
            payDate: "2026-07-15",
            payFrequency: "BIWEEKLY",
            currency: "USD",
            notes: "July biweekly pilot payroll run",
          },
          lines: {
            items: [
              {
                department: "ENGINEERING",
                costCode: "ENG-100",
                headcount: 2,
                avgPayCents: 120_000,
              },
              {
                department: "OPERATIONS",
                costCode: "OPS-200",
                headcount: 2,
                avgPayCents: 75_000,
              },
            ],
          },
        },
        payrollClerk,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalGrossCents).toBe(390_000);

      // Unauthorized submission by CFO must fail with RbacError
      await expect(
        executeTransition(env.db, payrollRunsManifest, {
          recordId: draft.id,
          transitionId: "submit_cfo",
          actor: cfo,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Submit to CFO (draft -> pending_cfo)
      const submitRes = await executeTransition(env.db, payrollRunsManifest, {
        recordId: draft.id,
        transitionId: "submit_cfo",
        actor: payrollClerk,
      });
      expect(submitRes.record.state).toBe("pending_cfo");
      expect(submitRes.journalEntries).toHaveLength(0);

      // Unauthorized approval by payroll_clerk must fail with RbacError
      await expect(
        executeTransition(env.db, payrollRunsManifest, {
          recordId: draft.id,
          transitionId: "approve_payroll",
          actor: payrollClerk,
          postingDate: new Date("2026-07-14T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Return to draft with reason and resubmit without posting GL entries
      const returnRes = await executeTransition(env.db, payrollRunsManifest, {
        recordId: draft.id,
        transitionId: "return_draft",
        actor: cfo,
        reason: "Verify operations overtime allocation before approval",
      });
      expect(returnRes.record.state).toBe("draft");
      expect(returnRes.journalEntries).toHaveLength(0);

      await executeTransition(env.db, payrollRunsManifest, {
        recordId: draft.id,
        transitionId: "submit_cfo",
        actor: payrollClerk,
      });

      // Locking fiscal period must block approval (which posts DR 6200 / CR 2200)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, payrollRunsManifest, {
          recordId: draft.id,
          transitionId: "approve_payroll",
          actor: cfo,
          postingDate: new Date("2026-07-14T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and approve payroll (pending_cfo -> approved)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const approveRes = await executeTransition(env.db, payrollRunsManifest, {
        recordId: draft.id,
        transitionId: "approve_payroll",
        actor: cfo,
        postingDate: new Date("2026-07-14T12:00:00.000Z"),
      });
      expect(approveRes.record.state).toBe("approved");
      expect(approveRes.journalEntries).toHaveLength(1);

      // Unauthorized disbursement by CFO must fail with RbacError
      await expect(
        executeTransition(env.db, payrollRunsManifest, {
          recordId: draft.id,
          transitionId: "disburse",
          actor: cfo,
          postingDate: new Date("2026-07-15T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Disburse payroll as treasurer: DR 2200 Accrued Payroll / CR 1000 Cash
      const disburseRes = await executeTransition(env.db, payrollRunsManifest, {
        recordId: draft.id,
        transitionId: "disburse",
        actor: treasurer,
        postingDate: new Date("2026-07-15T12:00:00.000Z"),
      });
      expect(disburseRes.record.state).toBe("disbursed");
      expect(disburseRes.journalEntries).toHaveLength(1);

      // Trial Balance check: 2200 clears to 0; 6200 = +390000; 1000 = -390000
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(390_000 * 2);
      expect(tb.totalCreditCents).toBe(390_000 * 2);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("2200")?.netBalanceCents).toBe(0);
      expect(byCode.get("6200")?.netBalanceCents).toBe(390_000);
      expect(byCode.get("1000")?.netBalanceCents).toBe(-390_000);

      const report = await assertKernelInvariants(env.db, [payrollRunsManifest]);
      expect(report.journalEntryCount).toBe(2);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("replays all seed payroll runs cleanly across disbursed, approved, and draft states", async () => {
    const env = await createSimEnvironment([payrollRunsManifest]);
    try {
      const finalStates: string[] = [];
      for (const seed of PAYROLL_RUN_SEEDS) {
        const created = await createRecord(
          env.db,
          payrollRunsManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          payrollClerk,
        );
        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, payrollRunsManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(finalStates).toEqual(["disbursed", "approved", "draft"]);
      await assertKernelInvariants(env.db, [payrollRunsManifest]);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(payrollRunsManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261221,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
