import {
  type Actor,
  InvalidStateTransitionError,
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
import { notesPayableManifest } from "./manifest.js";
import { NOTES_PAYABLE_SEEDS } from "./seed.js";

const loanOfficer: Actor = { id: "u_loan_officer", roles: ["loan_officer"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-notes-payable invariants", () => {
  it("completes draft -> active -> (interest x2) -> repaid lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([notesPayableManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        notesPayableManifest,
        {
          data: {
            noteRef: "NP-2026-9001",
            lenderName: "Granite Peak Bank",
            facilityType: "TERM_LOAN",
            annualRateBps: 720,
            fundingDate: "2026-07-01",
            maturityDate: "2029-06-30",
            currency: "USD",
            interestPaymentCents: 60_000,
            notes: "Three-year growth capital term loan",
          },
          lines: {
            tranches: [
              {
                trancheCode: "TL-A",
                description: "Term Loan A — Initial Draw",
                quantity: 1,
                unitAmountCents: 6_000_000,
              },
              {
                trancheCode: "TL-B",
                description: "Term Loan B — Delayed Draw",
                quantity: 2,
                unitAmountCents: 2_000_000,
              },
            ],
          },
        },
        loanOfficer,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.principalCents).toBe(10_000_000);

      // Unauthorized funding attempt by loan_officer must fail with RbacError
      await expect(
        executeTransition(env.db, notesPayableManifest, {
          recordId: draft.id,
          transitionId: "fund_loan",
          actor: loanOfficer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Interest cannot be paid on an unfunded draft note
      await expect(
        executeTransition(env.db, notesPayableManifest, {
          recordId: draft.id,
          transitionId: "pay_interest",
          actor: treasurer,
        }),
      ).rejects.toBeInstanceOf(InvalidStateTransitionError);

      // Locking fiscal period must block loan funding (posts DR 1000 / CR 2400)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, notesPayableManifest, {
          recordId: draft.id,
          transitionId: "fund_loan",
          actor: treasurer,
          postingDate: new Date("2026-07-01T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and fund as treasurer: DR 1000 / CR 2400
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const fundedRes = await executeTransition(env.db, notesPayableManifest, {
        recordId: draft.id,
        transitionId: "fund_loan",
        actor: treasurer,
        postingDate: new Date("2026-07-01T12:00:00.000Z"),
      });
      expect(fundedRes.record.state).toBe("active");
      expect(fundedRes.journalEntries).toHaveLength(1);

      const midTb = await getTrialBalance(env.db);
      expect(midTb.isBalanced).toBe(true);
      const midByCode = new Map(midTb.accounts.map((a) => [a.code, a]));
      expect(midByCode.get("1000")?.netBalanceCents).toBe(10_000_000);
      expect(midByCode.get("2400")?.netBalanceCents).toBe(10_000_000);
      expect(midByCode.get("6500")?.netBalanceCents ?? 0).toBe(0);

      // Unauthorized interest payment by loan_officer must fail with RbacError
      await expect(
        executeTransition(env.db, notesPayableManifest, {
          recordId: draft.id,
          transitionId: "pay_interest",
          actor: loanOfficer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Two interest payments (active -> active self-loop): DR 6500 / CR 1000
      const interest1 = await executeTransition(env.db, notesPayableManifest, {
        recordId: draft.id,
        transitionId: "pay_interest",
        actor: treasurer,
        postingDate: new Date("2026-07-31T12:00:00.000Z"),
      });
      expect(interest1.record.state).toBe("active");
      expect(interest1.journalEntries).toHaveLength(1);

      const interest2 = await executeTransition(env.db, notesPayableManifest, {
        recordId: draft.id,
        transitionId: "pay_interest",
        actor: financeManager,
        postingDate: new Date("2026-08-31T12:00:00.000Z"),
      });
      expect(interest2.record.state).toBe("active");

      // Repay principal as treasurer: DR 2400 / CR 1000
      const repaidRes = await executeTransition(env.db, notesPayableManifest, {
        recordId: draft.id,
        transitionId: "repay_loan",
        actor: treasurer,
        postingDate: new Date("2026-09-30T12:00:00.000Z"),
      });
      expect(repaidRes.record.state).toBe("repaid");
      expect(repaidRes.journalEntries).toHaveLength(1);

      // No further interest may be paid on a repaid (terminal) note
      await expect(
        executeTransition(env.db, notesPayableManifest, {
          recordId: draft.id,
          transitionId: "pay_interest",
          actor: treasurer,
        }),
      ).rejects.toBeInstanceOf(InvalidStateTransitionError);

      const finalTb = await getTrialBalance(env.db);
      expect(finalTb.isBalanced).toBe(true);
      expect(finalTb.totalDebitCents).toBe(20_120_000);
      expect(finalTb.totalCreditCents).toBe(20_120_000);

      const finalByCode = new Map(finalTb.accounts.map((a) => [a.code, a]));
      expect(finalByCode.get("1000")?.netBalanceCents).toBe(-120_000);
      expect(finalByCode.get("2400")?.netBalanceCents).toBe(0);
      expect(finalByCode.get("6500")?.netBalanceCents).toBe(120_000);

      const report = await assertKernelInvariants(env.db, [notesPayableManifest]);
      expect(report.journalEntryCount).toBe(4);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("cancels a draft note with reason and zero GL postings", async () => {
    const env = await createSimEnvironment([notesPayableManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        notesPayableManifest,
        {
          data: {
            noteRef: "NP-2026-9002",
            lenderName: "Northgate Capital Partners",
            facilityType: "BRIDGE_LOAN",
            annualRateBps: 1150,
            fundingDate: "2026-11-01",
            maturityDate: "2027-04-30",
            currency: "USD",
            interestPaymentCents: 115_000,
            notes: "Bridge financing no longer required after equity close",
          },
          lines: {
            tranches: [
              {
                trancheCode: "BR-1",
                description: "Bridge Facility — Single Draw",
                quantity: 1,
                unitAmountCents: 2_400_000,
              },
            ],
          },
        },
        loanOfficer,
      );

      // Unauthorized cancel attempt by treasurer must fail with RbacError
      await expect(
        executeTransition(env.db, notesPayableManifest, {
          recordId: draft.id,
          transitionId: "cancel",
          actor: treasurer,
          reason: "Attempted unauthorized cancel",
        }),
      ).rejects.toBeInstanceOf(RbacError);

      const cancelledRes = await executeTransition(env.db, notesPayableManifest, {
        recordId: draft.id,
        transitionId: "cancel",
        actor: loanOfficer,
        reason: "Term sheet withdrawn prior to lender disbursement",
      });
      expect(cancelledRes.record.state).toBe("cancelled");
      expect(cancelledRes.journalEntries).toHaveLength(0);

      const report = await assertKernelInvariants(env.db, [notesPayableManifest]);
      expect(report.journalEntryCount).toBe(0);
    } finally {
      await env.close();
    }
  });

  it("replays all seed notes cleanly across active, repaid, and draft states", async () => {
    const env = await createSimEnvironment([notesPayableManifest]);
    try {
      const finalStates: string[] = [];
      const principals: number[] = [];

      for (const seed of NOTES_PAYABLE_SEEDS) {
        const created = await createRecord(
          env.db,
          notesPayableManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          loanOfficer,
        );
        principals.push(Number(created.record.data.principalCents));

        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, notesPayableManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(finalStates).toEqual(["active", "repaid", "draft"]);
      expect(principals).toEqual([25_000_000, 6_000_000, 3_500_000]);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1000")?.netBalanceCents).toBe(24_456_875);
      expect(byCode.get("2400")?.netBalanceCents).toBe(25_000_000);
      expect(byCode.get("6500")?.netBalanceCents).toBe(543_125);

      const report = await assertKernelInvariants(env.db, [notesPayableManifest]);
      expect(report.journalEntryCount).toBe(5);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(notesPayableManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261226,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
