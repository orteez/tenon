import {
  type Actor,
  GuardViolationError,
  InvalidStateTransitionError,
  PeriodLockedError,
  RbacError,
  ScheduleCompleteError,
  createFiscalPeriod,
  createRecord,
  executeTransition,
  getFinancialStatements,
  getRecord,
  getTrialBalance,
  listJournalEntries,
  runScheduledTransitions,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";
import {
  type SimEnvironment,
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

const PERIODS = ["p2027_01", "p2027_02", "p2027_03", "p2027_04"] as const;

async function seedMonthlyPeriods(env: SimEnvironment): Promise<void> {
  for (const [idx, id] of PERIODS.entries()) {
    await createFiscalPeriod(env.db, {
      id,
      name: `2027-0${idx + 1}`,
      startDate: new Date(Date.UTC(2027, idx, 1)),
      endDate: new Date(Date.UTC(2027, idx + 1, 0, 23, 59, 59, 999)),
    });
  }
}

/** Creates and capitalizes a single-component asset (capitalized Dec 2026). */
async function capitalizedAsset(
  env: SimEnvironment,
  manifest: ModuleManifest,
  opts: { id: string; costCents: number; usefulLifeMonths: number },
): Promise<string> {
  const { record } = await createRecord(
    env.db,
    manifest,
    {
      id: opts.id,
      data: {
        assetTag: `FA-${opts.id}`,
        assetName: "Test Asset",
        assetCategory: "COMPUTE_HARDWARE",
        inServiceDate: "2026-12-15",
        usefulLifeMonths: opts.usefulLifeMonths,
        currency: "USD",
      },
      lines: {
        items: [
          {
            serialNumber: `SN-${opts.id}`,
            component: "Single component",
            quantity: 1,
            unitCostCents: opts.costCents,
          },
        ],
      },
    },
    assetCustodian,
  );
  await executeTransition(env.db, manifest, {
    recordId: record.id,
    transitionId: "capitalize",
    actor: accountant,
    postingDate: new Date("2026-12-15T12:00:00.000Z"),
  });
  return record.id;
}

async function depreciationEntries(env: SimEnvironment, moduleId: string, recordId: string) {
  const entries = await listJournalEntries(env.db, { moduleId, recordId });
  return entries
    .filter((e) => e.entry.transitionId === "depreciate_period")
    .sort((a, b) => a.entry.postingDate.getTime() - b.entry.postingDate.getTime());
}

function creditOn(entry: { lines: { accountCode: string; side: string; amountCents: number }[] }) {
  return entry.lines
    .filter((l) => l.accountCode === "1510" && l.side === "credit")
    .reduce((s, l) => s + l.amountCents, 0);
}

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
          transitionId: "depreciate_period",
          actor: assetCustodian,
          postingDate: new Date("2026-07-31T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // One month of straight-line depreciation: $18,000.00 / 60 = $300.00
      // DR 6300 Depreciation Expense / CR 1510 Accumulated Depreciation; asset stays active.
      const depRes = await executeTransition(env.db, fixedAssetsManifest, {
        recordId: draft.id,
        transitionId: "depreciate_period",
        actor: accountant,
        postingDate: new Date("2026-07-31T12:00:00.000Z"),
      });
      expect(depRes.record.state).toBe("active");
      expect(depRes.journalEntries).toHaveLength(1);
      expect(depRes.schedule).toMatchObject({ installmentCents: 30_000, completes: false });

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

      // Dispose a partially depreciated (still active) asset with reason (no additional GL posting)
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

  it("depreciates monthly via the schedule runner with exact rounding, idempotency, and completesTo", async () => {
    const env = await createSimEnvironment([fixedAssetsManifest]);
    try {
      await seedMonthlyPeriods(env);
      const recordId = await capitalizedAsset(env, fixedAssetsManifest, {
        id: "fa_round",
        costCents: 100_000,
        usefulLifeMonths: 3,
      });
      const run = (periodId: string, actor: Actor = accountant) =>
        runScheduledTransitions(env.db, [fixedAssetsManifest], { periodId, actor });

      const jan = await run("p2027_01");
      expect(jan.executed).toEqual([
        {
          moduleId: "fixed-assets",
          recordId,
          transitionId: "depreciate_period",
          journalEntryId: expect.any(String),
          amountCents: 33_333,
          completed: false,
        },
      ]);
      expect(jan.skipped).toEqual([]);

      // Re-running the same fiscal period is a no-op
      const janAgain = await run("p2027_01");
      expect(janAgain.executed).toEqual([]);
      expect(janAgain.skipped).toEqual([
        {
          moduleId: "fixed-assets",
          recordId,
          transitionId: "depreciate_period",
          reason: "already_posted_for_period",
        },
      ]);

      const feb = await run("p2027_02");
      expect(feb.executed[0]).toMatchObject({ amountCents: 33_333, completed: false });
      expect((await getRecord(env.db, fixedAssetsManifest, recordId)).state).toBe("active");

      // Final installment absorbs the rounding remainder and completes to `depreciated`
      const mar = await run("p2027_03");
      expect(mar.executed[0]).toMatchObject({ amountCents: 33_334, completed: true });
      expect((await getRecord(env.db, fixedAssetsManifest, recordId)).state).toBe("depreciated");

      const entries = await depreciationEntries(env, "fixed-assets", recordId);
      expect(entries.map(creditOn)).toEqual([33_333, 33_333, 33_334]);
      expect(entries.map((e) => e.entry.postingDate.toISOString())).toEqual([
        "2027-01-31T23:59:59.999Z",
        "2027-02-28T23:59:59.999Z",
        "2027-03-31T23:59:59.999Z",
      ]);

      // Fully depreciated: net book value is zero (zero salvage value)
      const tb = await getTrialBalance(env.db);
      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1500")?.netBalanceCents).toBe(100_000);
      expect(byCode.get("1510")?.netBalanceCents).toBe(100_000);
      expect(byCode.get("6300")?.netBalanceCents).toBe(100_000);
      expect(tb.lines.find((l) => l.accountCode === "1510")?.isContra).toBe(true);

      // Completed asset is no longer in a `from` state of depreciate_period
      const apr = await run("p2027_04");
      expect(apr.executed).toEqual([]);
      expect(apr.skipped).toEqual([]);
      await expect(
        executeTransition(env.db, fixedAssetsManifest, {
          recordId,
          transitionId: "depreciate_period",
          actor: accountant,
          postingDate: new Date("2027-04-30T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(InvalidStateTransitionError);

      // Dispose from depreciated
      const disposed = await executeTransition(env.db, fixedAssetsManifest, {
        recordId,
        transitionId: "dispose_asset",
        actor: accountant,
        reason: "End of useful life; recycled",
      });
      expect(disposed.record.state).toBe("disposed");
      expect(disposed.journalEntries).toHaveLength(0);

      await assertKernelInvariants(env.db, [fixedAssetsManifest]);
    } finally {
      await env.close();
    }
  });

  it("enforces RBAC, period lock, and useful-life guards on scheduled depreciation", async () => {
    const env = await createSimEnvironment([fixedAssetsManifest]);
    try {
      await seedMonthlyPeriods(env);
      const recordId = await capitalizedAsset(env, fixedAssetsManifest, {
        id: "fa_gated",
        costCents: 120_000,
        usefulLifeMonths: 12,
      });
      const run = (periodId: string, actor: Actor = accountant) =>
        runScheduledTransitions(env.db, [fixedAssetsManifest], { periodId, actor });

      // asset_custodian cannot post depreciation
      const forbidden = await run("p2027_01", assetCustodian);
      expect(forbidden.executed).toEqual([]);
      expect(forbidden.skipped).toEqual([
        expect.objectContaining({ recordId, reason: "forbidden" }),
      ]);

      // Locked period blocks both the runner and a manual posting into it
      await setFiscalPeriodStatus(env.db, "p2027_01", "locked", financeManager, "Month-end close");
      const locked = await run("p2027_01");
      expect(locked.executed).toEqual([]);
      expect(locked.skipped).toEqual([
        expect.objectContaining({ recordId, reason: "period_locked" }),
      ]);
      await expect(
        executeTransition(env.db, fixedAssetsManifest, {
          recordId,
          transitionId: "depreciate_period",
          actor: accountant,
          postingDate: new Date("2027-01-31T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      await setFiscalPeriodStatus(env.db, "p2027_01", "open", financeManager, "Reopen");
      const jan = await run("p2027_01", financeManager);
      expect(jan.executed[0]).toMatchObject({ recordId, amountCents: 10_000, completed: false });

      // Zero useful life fails the guard (never a divide-by-zero posting)
      const zeroLifeId = await capitalizedAsset(env, fixedAssetsManifest, {
        id: "fa_zero_life",
        costCents: 50_000,
        usefulLifeMonths: 0,
      });
      await expect(
        executeTransition(env.db, fixedAssetsManifest, {
          recordId: zeroLifeId,
          transitionId: "depreciate_period",
          actor: accountant,
          postingDate: new Date("2027-02-28T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(GuardViolationError);
      const feb = await run("p2027_02");
      expect(feb.executed.map((i) => i.recordId)).toEqual([recordId]);
      expect(feb.skipped).toEqual([
        expect.objectContaining({ recordId: zeroLifeId, reason: "error" }),
      ]);
      expect((await depreciationEntries(env, "fixed-assets", zeroLifeId)).length).toBe(0);

      await assertKernelInvariants(env.db, [fixedAssetsManifest]);
    } finally {
      await env.close();
    }
  });

  it("raises SCHEDULE_COMPLETE once the schedule is exhausted when no completesTo is declared", async () => {
    // With the shipped manifest the final installment moves the asset to `depreciated`, so
    // SCHEDULE_COMPLETE is unreachable there. This variant drops completesTo to prove the same
    // straight-line amount definition refuses to over-depreciate.
    const openEnded = defineModule({
      ...fixedAssetsManifest,
      id: "fixed-assets-open-ended",
      tableName: "fixed_assets_open_ended",
      transitions: fixedAssetsManifest.transitions.map((t) =>
        t.id === "depreciate_period" ? { ...t, schedule: { cadence: "monthly" as const } } : t,
      ),
    });
    const env = await createSimEnvironment([openEnded]);
    try {
      await seedMonthlyPeriods(env);
      const recordId = await capitalizedAsset(env, openEnded, {
        id: "fa_open",
        costCents: 1_001,
        usefulLifeMonths: 2,
      });
      const first = await executeTransition(env.db, openEnded, {
        recordId,
        transitionId: "depreciate_period",
        actor: accountant,
        postingDate: new Date("2027-01-31T12:00:00.000Z"),
      });
      expect(first.schedule).toMatchObject({ installmentCents: 500, completes: false });
      const second = await executeTransition(env.db, openEnded, {
        recordId,
        transitionId: "depreciate_period",
        actor: accountant,
        postingDate: new Date("2027-02-28T12:00:00.000Z"),
      });
      expect(second.schedule).toMatchObject({ installmentCents: 501, completes: true });
      expect(second.record.state).toBe("active");

      const attempt = executeTransition(env.db, openEnded, {
        recordId,
        transitionId: "depreciate_period",
        actor: accountant,
        postingDate: new Date("2027-03-31T12:00:00.000Z"),
      });
      await expect(attempt).rejects.toBeInstanceOf(ScheduleCompleteError);
      await expect(attempt).rejects.toMatchObject({ code: "SCHEDULE_COMPLETE", statusCode: 422 });

      const mar = await runScheduledTransitions(env.db, [openEnded], {
        periodId: "p2027_03",
        actor: accountant,
      });
      expect(mar.skipped).toEqual([
        expect.objectContaining({ recordId, reason: "schedule_complete" }),
      ]);

      // Disposal is still allowed from active
      const disposed = await executeTransition(env.db, openEnded, {
        recordId,
        transitionId: "dispose_asset",
        actor: financeManager,
        reason: "Scrapped",
      });
      expect(disposed.record.state).toBe("disposed");
      await assertKernelInvariants(env.db, [openEnded]);
    } finally {
      await env.close();
    }
  });

  it("replays all seed fixed assets cleanly and preserves seeded GL balances", async () => {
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
      expect(finalStates).toEqual(["active", "active", "draft"]);

      const tb = await getTrialBalance(env.db);
      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("1500")?.netBalanceCents).toBe(2_440_000);
      expect(byCode.get("1000")?.netBalanceCents).toBe(-2_440_000);
      expect(byCode.get("1510")?.netBalanceCents).toBe(30_000);
      expect(byCode.get("6300")?.netBalanceCents).toBe(30_000);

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
