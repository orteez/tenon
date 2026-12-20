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
import { fixedAssetsManifest } from "./manifest.js";
import { FIXED_ASSET_SEEDS } from "./seed.js";

const assetCustodian: Actor = { id: "u_custodian", roles: ["asset_custodian"] };
const accountant: Actor = { id: "u_accountant", roles: ["accountant"] };
const financeManager: Actor = { id: "u_finance_mgr", roles: ["finance_manager"] };

describe("@tenon/module-fixed-assets invariants", () => {
  it("completes full lifecycle with balanced GL postings and contra-asset depreciation", async () => {
    const env = await createSimEnvironment([fixedAssetsManifest]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        fixedAssetsManifest,
        {
          data: {
            assetTag: "FA-2026-901",
            assetName: "5-Axis CNC Machining Center",
            assetCategory: "MACHINERY",
            inServiceDate: "2026-07-01",
            usefulLifeMonths: 60,
            currency: "USD",
            periodDepreciationCents: 30_000,
            notes: "Installed in Bay 4",
          },
          lines: {
            items: [
              {
                serialNumber: "CNC-5AX-9001",
                component: "5-Axis Spindle Frame",
                quantity: 1,
                unitCostCents: 1_550_000,
              },
              {
                serialNumber: "CNC-CTL-9002",
                component: "Controller & Probe Kit",
                quantity: 1,
                unitCostCents: 250_000,
              },
            ],
          },
        },
        assetCustodian,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.capitalizedCostCents).toBe(1_800_000);

      // Unauthorized capitalization attempt by asset_custodian must fail with RbacError
      await expect(
        executeTransition(env.db, fixedAssetsManifest, {
          recordId: draft.id,
          transitionId: "capitalize",
          actor: assetCustodian,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Locking fiscal period must block capitalization (posts DR 1500 / CR 1000)
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", financeManager, "Close");
      await expect(
        executeTransition(env.db, fixedAssetsManifest, {
          recordId: draft.id,
          transitionId: "capitalize",
          actor: accountant,
          postingDate: new Date("2026-07-01T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen period and capitalize asset
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", financeManager, "Reopen");

      const capRes = await executeTransition(env.db, fixedAssetsManifest, {
        recordId: draft.id,
        transitionId: "capitalize",
        actor: accountant,
        postingDate: new Date("2026-07-01T12:00:00.000Z"),
      });
      expect(capRes.record.state).toBe("active");
      expect(capRes.journalEntries).toHaveLength(1);

      // Unauthorized depreciation attempt by asset_custodian must fail with RbacError
      await expect(
        executeTransition(env.db, fixedAssetsManifest, {
          recordId: draft.id,
          transitionId: "record_depreciation",
          actor: assetCustodian,
          postingDate: new Date("2026-07-31T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Post period depreciation: DR 6300 Depreciation Expense / CR 1510 Accumulated Depreciation
      const depRes = await executeTransition(env.db, fixedAssetsManifest, {
        recordId: draft.id,
        transitionId: "record_depreciation",
        actor: accountant,
        postingDate: new Date("2026-07-31T12:00:00.000Z"),
      });
      expect(depRes.record.state).toBe("depreciated");
      expect(depRes.journalEntries).toHaveLength(1);

      // Trial Balance verification
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(1_830_000);
      expect(tb.totalCreditCents).toBe(1_830_000);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1500")?.netBalanceCents).toBe(1_800_000);
      expect(byCode.get("1000")?.netBalanceCents).toBe(-1_800_000);
      expect(byCode.get("1510")?.netBalanceCents).toBe(30_000);
      expect(byCode.get("6300")?.netBalanceCents).toBe(30_000);

      // Contra-asset flagging on trial balance lines
      const lineByCode = new Map(tb.lines.map((l) => [l.accountCode, l]));
      expect(lineByCode.get("1510")).toMatchObject({
        accountType: "asset",
        normalBalance: "credit",
        isContra: true,
        balanceCents: 30_000,
      });
      expect(lineByCode.get("1500")).toMatchObject({ normalBalance: "debit", isContra: false });
      expect(lineByCode.get("6300")?.isContra).toBe(false);

      // Financial Statements: contra-asset 1510 reduces net assets cleanly & equation holds
      const statements = await getFinancialStatements(env.db);
      expect(statements.balanceSheet.equationHolds).toBe(true);

      const assetByCode = new Map(statements.balanceSheet.assetAccounts.map((a) => [a.code, a]));
      expect(assetByCode.get("1500")?.balanceCents).toBe(1_800_000);
      expect(assetByCode.get("1510")?.balanceCents).toBe(-30_000);
      expect(assetByCode.get("1000")?.balanceCents).toBe(-1_800_000);

      const netPpeCents =
        (assetByCode.get("1500")?.balanceCents ?? 0) + (assetByCode.get("1510")?.balanceCents ?? 0);
      expect(netPpeCents).toBe(1_770_000);
      expect(statements.balanceSheet.totalAssetsCents).toBe(-30_000);
      expect(statements.incomeStatement.totalExpenseCents).toBe(30_000);
      expect(statements.incomeStatement.netIncomeCents).toBe(-30_000);
      expect(statements.balanceSheet.retainedEarningsCents).toBe(-30_000);
      expect(statements.balanceSheet.totalLiabilitiesAndEquityCents).toBe(-30_000);

      // Dispose asset with reason (no additional GL posting)
      const disposeRes = await executeTransition(env.db, fixedAssetsManifest, {
        recordId: draft.id,
        transitionId: "dispose_asset",
        actor: financeManager,
        reason: "Retired from Bay 4 and sold to certified industrial liquidator",
      });
      expect(disposeRes.record.state).toBe("disposed");
      expect(disposeRes.journalEntries).toHaveLength(0);

      const report = await assertKernelInvariants(env.db, [fixedAssetsManifest]);
      expect(report.journalEntryCount).toBe(2);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("replays all seed fixed assets cleanly across depreciated, active, and draft states", async () => {
    const env = await createSimEnvironment([fixedAssetsManifest]);
    try {
      const finalStates: string[] = [];
      const capitalizedCosts: number[] = [];

      for (const seed of FIXED_ASSET_SEEDS) {
        const created = await createRecord(
          env.db,
          fixedAssetsManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          assetCustodian,
        );
        capitalizedCosts.push(Number(created.record.data.capitalizedCostCents));
        let state = created.record.state;
        for (const step of seed.targetTransitions) {
          const res = await executeTransition(env.db, fixedAssetsManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
          state = res.record.state;
        }
        finalStates.push(state);
      }

      expect(capitalizedCosts).toEqual([1_800_000, 640_000, 420_000]);
      expect(finalStates).toEqual(["depreciated", "active", "draft"]);

      const statements = await getFinancialStatements(env.db);
      expect(statements.balanceSheet.equationHolds).toBe(true);
      await assertKernelInvariants(env.db, [fixedAssetsManifest]);
    } finally {
      await env.close();
    }
  });

  it("passes 100% of fast-check stateful fuzz runs with strict invariant checks after every step", async () => {
    const summary = await runModuleFuzzSuite(fixedAssetsManifest, {
      numRuns: 40,
      maxCommandsPerRun: 16,
      seed: 20261223,
    });

    expect(summary.runsExecuted).toBe(40);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(200);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(summary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });
});
