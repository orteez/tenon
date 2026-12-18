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
import { capitalContributionsManifest } from "./manifest.js";
import { CAPITAL_CONTRIBUTION_SEEDS } from "./seed.js";

const legalCounsel: Actor = { id: "u_legal_counsel", roles: ["legal_counsel"] };
const boardMember: Actor = { id: "u_board_member", roles: ["board_member"] };
const treasurer: Actor = { id: "u_treasurer", roles: ["treasurer"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-capital-contributions invariants", () => {
  it("completes full equity capitalization lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([capitalContributionsManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        capitalContributionsManifest,
        {
          data: {
            contributionNumber: "EQ-2026-9001",
            investorName: "Summit Venture Capital II LP",
            shareClass: "SERIES_A_PREFERRED",
            closingDate: "2026-07-15",
            currency: "USD",
            notes: "Series A lead investor closing tranche",
          },
          lines: {
            items: [
              {
                certificateCode: "SA-2026-0001",
                description: "Series A Preferred — Primary Tranche",
                sharesIssued: 100_000,
                pricePerShareCents: 250,
              },
              {
                certificateCode: "SA-2026-0002",
                description: "Series A Preferred — Pro-Rata Follow-On",
                sharesIssued: 20_000,
                pricePerShareCents: 250,
              },
            ],
          },
        },
        legalCounsel,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalProceedsCents).toBe(30_000_000);

      // Unauthorized board approval attempt by legal_counsel must fail with RbacError
      await expect(
        executeTransition(env.db, capitalContributionsManifest, {
          recordId: draft.id,
          transitionId: "approve_board",
          actor: legalCounsel,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Board member approves resolution without posting GL entries yet
      const approvedRes = await executeTransition(env.db, capitalContributionsManifest, {
        recordId: draft.id,
        transitionId: "approve_board",
        actor: boardMember,
      });
      expect(approvedRes.record.state).toBe("board_approved");
      expect(approvedRes.journalEntries).toHaveLength(0);

      // Return to draft with reason, then re-approve without duplicate GL entries
      const returnedRes = await executeTransition(env.db, capitalContributionsManifest, {
        recordId: draft.id,
        transitionId: "return_draft",
        actor: boardMember,
        reason: "Confirming updated certificate serial numbers prior to wire release",
      });
      expect(returnedRes.record.state).toBe("draft");
      expect(returnedRes.journalEntries).toHaveLength(0);

      const reApprovedRes = await executeTransition(env.db, capitalContributionsManifest, {
        recordId: draft.id,
        transitionId: "approve_board",
        actor: boardMember,
      });
      expect(reApprovedRes.record.state).toBe("board_approved");

      // Unauthorized funding attempt by board_member must fail with RbacError
      await expect(
        executeTransition(env.db, capitalContributionsManifest, {
          recordId: draft.id,
          transitionId: "record_funding",
          actor: boardMember,
          postingDate: new Date("2026-07-15T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Locking fiscal period must block funding settlement (which posts DR 1000 / CR 3000)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, capitalContributionsManifest, {
          recordId: draft.id,
          transitionId: "record_funding",
          actor: treasurer,
          postingDate: new Date("2026-07-15T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and record funding as treasurer: DR 1000 Cash / CR 3000 Common Stock & Paid-In Capital
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const fundedRes = await executeTransition(env.db, capitalContributionsManifest, {
        recordId: draft.id,
        transitionId: "record_funding",
        actor: treasurer,
        postingDate: new Date("2026-07-15T12:00:00.000Z"),
      });
      expect(fundedRes.record.state).toBe("funded");
      expect(fundedRes.journalEntries).toHaveLength(1);

      // Trial Balance check: Cash (1000) = +30_000_000; Common Stock & Paid-In Capital (3000) = +30_000_000
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(30_000_000);
      expect(tb.totalCreditCents).toBe(30_000_000);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1000")?.netBalanceCents).toBe(30_000_000);
      expect(byCode.get("3000")?.netBalanceCents).toBe(30_000_000);

      const report = await assertKernelInvariants(env.db, [capitalContributionsManifest]);
      expect(report.journalEntryCount).toBe(1);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("replays all seed capital contributions cleanly across funded and board_approved states", async () => {
    const env = await createSimEnvironment([capitalContributionsManifest]);
    try {
      const finalStates: string[] = [];
      const totals: number[] = [];

      for (const seed of CAPITAL_CONTRIBUTION_SEEDS) {
        const created = await createRecord(
          env.db,
          capitalContributionsManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          legalCounsel,
        );
        totals.push(Number(created.record.data.totalProceedsCents));

        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, capitalContributionsManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(finalStates).toEqual(["funded", "board_approved"]);
      expect(totals).toEqual([10_000_000, 2_500_000]);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1000")?.netBalanceCents).toBe(10_000_000);
      expect(byCode.get("3000")?.netBalanceCents).toBe(10_000_000);

      const report = await assertKernelInvariants(env.db, [capitalContributionsManifest]);
      expect(report.journalEntryCount).toBe(1);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(capitalContributionsManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261222,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
