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
import { expenseReportsManifest } from "./manifest.js";
import { EXPENSE_REPORT_SEEDS } from "./seed.js";

const employee: Actor = { id: "u_employee", roles: ["employee"] };
const manager: Actor = { id: "u_manager", roles: ["manager"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-expense-reports invariants", () => {
  it("completes full expense reimbursement lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([expenseReportsManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        expenseReportsManifest,
        {
          data: {
            reportNumber: "EXP-2026-9001",
            employeeName: "Jordan Taylor",
            employeeCode: "EMP-112",
            department: "ENGINEERING",
            currency: "USD",
            submittedDate: "2026-07-01",
            notes: "Customer architecture workshop travel",
          },
          lines: {
            items: [
              {
                category: "TRAVEL",
                merchant: "United Airlines",
                quantity: 1,
                unitAmountCents: 65_000,
              },
              {
                category: "LODGING",
                merchant: "Hyatt Regency",
                quantity: 2,
                unitAmountCents: 25_000,
              },
              {
                category: "MEALS",
                merchant: "Bistro Central",
                quantity: 1,
                unitAmountCents: 10_000,
              },
            ],
          },
        },
        employee,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalAmountCents).toBe(125_000);

      // Submit draft as employee
      const submitRes = await executeTransition(env.db, expenseReportsManifest, {
        recordId: draft.id,
        transitionId: "submit",
        actor: employee,
      });
      expect(submitRes.record.state).toBe("submitted");
      expect(submitRes.journalEntries).toHaveLength(0);

      // Unauthorized approval attempt by employee must fail with RbacError
      await expect(
        executeTransition(env.db, expenseReportsManifest, {
          recordId: draft.id,
          transitionId: "approve",
          actor: employee,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Manager can return to draft without posting GL entries, and employee can re-submit
      const returnRes = await executeTransition(env.db, expenseReportsManifest, {
        recordId: draft.id,
        transitionId: "return_draft",
        actor: manager,
        reason: "Attach itemized hotel folio before approval",
      });
      expect(returnRes.record.state).toBe("draft");
      expect(returnRes.journalEntries).toHaveLength(0);

      await executeTransition(env.db, expenseReportsManifest, {
        recordId: draft.id,
        transitionId: "submit",
        actor: employee,
      });

      // Locking fiscal period must block approval (which posts DR 6100 / CR 2120)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, expenseReportsManifest, {
          recordId: draft.id,
          transitionId: "approve",
          actor: manager,
          postingDate: new Date("2026-07-02T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and approve report: DR 6100 Operating & Travel Expense / CR 2120 Accrued Reimbursements
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const approveRes = await executeTransition(env.db, expenseReportsManifest, {
        recordId: draft.id,
        transitionId: "approve",
        actor: manager,
        postingDate: new Date("2026-07-02T12:00:00.000Z"),
      });
      expect(approveRes.record.state).toBe("approved");
      expect(approveRes.journalEntries).toHaveLength(1);

      // Unauthorized reimbursement attempt by manager must fail with RbacError
      await expect(
        executeTransition(env.db, expenseReportsManifest, {
          recordId: draft.id,
          transitionId: "reimburse",
          actor: manager,
          postingDate: new Date("2026-07-05T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Reimburse as treasurer: DR 2120 Accrued Employee Reimbursements / CR 1000 Cash - Operating
      const reimburseRes = await executeTransition(env.db, expenseReportsManifest, {
        recordId: draft.id,
        transitionId: "reimburse",
        actor: treasurer,
        postingDate: new Date("2026-07-05T12:00:00.000Z"),
      });
      expect(reimburseRes.record.state).toBe("reimbursed");
      expect(reimburseRes.journalEntries).toHaveLength(1);

      // Trial Balance check: 2120 clears to 0; 6100 = +125000; 1000 = -125000
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(125_000 * 2);
      expect(tb.totalCreditCents).toBe(125_000 * 2);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("2120")?.netBalanceCents).toBe(0);
      expect(byCode.get("6100")?.netBalanceCents).toBe(125_000);
      expect(byCode.get("1000")?.netBalanceCents).toBe(-125_000);

      const report = await assertKernelInvariants(env.db, [expenseReportsManifest]);
      expect(report.journalEntryCount).toBe(2);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("replays all seed expense reports cleanly across reimbursed, approved, and submitted states", async () => {
    const env = await createSimEnvironment([expenseReportsManifest]);
    try {
      const finalStates: string[] = [];
      for (const seed of EXPENSE_REPORT_SEEDS) {
        const created = await createRecord(
          env.db,
          expenseReportsManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          employee,
        );
        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, expenseReportsManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(finalStates).toEqual(["reimbursed", "approved", "submitted"]);
      await assertKernelInvariants(env.db, [expenseReportsManifest]);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(expenseReportsManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261220,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
