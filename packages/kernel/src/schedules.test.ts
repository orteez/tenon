import {
  type Actor,
  GuardViolationError,
  InvalidStateTransitionError,
  ScheduleCompleteError,
  type ScheduledRunResult,
  computeStraightLineInstallment,
  countMonthsInclusive,
  createFiscalPeriod,
  createKernelApp,
  createRecord,
  executeTransition,
  getRecord,
  journalEntries,
  listJournalEntries,
  reverseJournalEntry,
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const accountant: Actor = { id: "u_acct", roles: ["accountant"] };
const clerk: Actor = { id: "u_clerk", roles: ["clerk"] };
const controller: Actor = { id: "u_ctrl", roles: ["controller"] };

const sharedAccounts = [
  { code: "1000", name: "Cash", type: "asset" as const, normalBalance: "debit" as const },
  {
    code: "1400",
    name: "Prepaid Expenses",
    type: "asset" as const,
    normalBalance: "debit" as const,
  },
  {
    code: "6400",
    name: "Insurance Expense",
    type: "expense" as const,
    normalBalance: "debit" as const,
  },
];

const roles = [
  {
    id: "accountant",
    label: "Accountant",
    permissions: ["read" as const, "create" as const, "update" as const, "transition" as const],
  },
  { id: "controller", label: "Controller", permissions: ["read" as const, "transition" as const] },
  { id: "clerk", label: "Clerk", permissions: ["read" as const, "create" as const] },
];

function prepaidLike(opts: {
  id: string;
  amount: Record<string, unknown>;
  completesTo?: string;
}): ModuleManifest {
  return defineModule({
    id: opts.id,
    name: `Prepaid ${opts.id}`,
    version: "1.0.0",
    description: "Ad-hoc prepaid-like module for schedule tests",
    entityName: "Prepaid",
    tableName: opts.id.replace(/-/g, "_"),
    fields: [
      { name: "ref", label: "Ref", type: "string", required: true },
      { name: "amountCents", label: "Amount", type: "money", required: true },
      { name: "coverageStart", label: "Coverage Start", type: "date" },
      { name: "coverageEnd", label: "Coverage End", type: "date" },
      { name: "months", label: "Months", type: "integer" },
    ],
    relations: [],
    roles,
    chartOfAccounts: sharedAccounts,
    states: [
      {
        id: "draft",
        label: "Draft",
        initial: true,
        editableFields: ["ref", "amountCents", "coverageStart", "coverageEnd", "months"],
      },
      { id: "prepaid", label: "Prepaid" },
      { id: "amortized", label: "Amortized", terminal: true },
    ],
    transitions: [
      {
        id: "pay",
        label: "Pay",
        from: ["draft"],
        to: "prepaid",
        allowedRoles: ["accountant"],
        guards: [{ type: "field_positive", field: "amountCents" }],
        ledgerHooks: [
          {
            id: "pay_gl",
            descriptionTemplate: "Pay {{ref}}",
            entries: [
              {
                accountCode: "1400",
                side: "debit",
                amount: { kind: "field", field: "amountCents" },
              },
              {
                accountCode: "1000",
                side: "credit",
                amount: { kind: "field", field: "amountCents" },
              },
            ],
          },
        ],
      },
      {
        id: "amortize_period",
        label: "Amortize period",
        from: ["prepaid"],
        to: "prepaid",
        allowedRoles: ["accountant", "controller"],
        schedule: {
          cadence: "monthly",
          ...(opts.completesTo ? { completesTo: opts.completesTo } : {}),
        },
        ledgerHooks: [
          {
            id: "amortize_gl",
            descriptionTemplate: "Amortize {{ref}}",
            entries: [
              { accountCode: "6400", side: "debit", amount: opts.amount as never },
              { accountCode: "1400", side: "credit", amount: opts.amount as never },
            ],
          },
        ],
      },
    ],
    surfaces: {
      web: {
        primitives: ["CollectionView", "RecordDetail", "StateActionBar"],
        collection: { title: "Prepaids", columns: ["ref", "state", "amountCents"] },
        detail: {
          titleField: "ref",
          sections: [{ id: "main", title: "Main", fields: ["ref", "amountCents"] }],
        },
      },
    },
  });
}

const datedManifest = prepaidLike({
  id: "sched-prepaids",
  completesTo: "amortized",
  amount: {
    kind: "straight_line",
    totalField: "amountCents",
    startField: "coverageStart",
    endField: "coverageEnd",
  },
});

const installmentManifest = prepaidLike({
  id: "sched-installments",
  amount: { kind: "straight_line", totalField: "amountCents", installmentsField: "months" },
});

const manifests = [datedManifest, installmentManifest];
const PERIODS = ["p2027_01", "p2027_02", "p2027_03", "p2027_04"] as const;

async function seedPeriods(env: SimEnvironment): Promise<void> {
  for (const [idx, id] of PERIODS.entries()) {
    const month = idx + 1;
    await createFiscalPeriod(env.db, {
      id,
      name: `2027-0${month}`,
      startDate: new Date(Date.UTC(2027, idx, 1)),
      endDate: new Date(Date.UTC(2027, month, 0, 23, 59, 59, 999)),
    });
  }
}

async function createPrepaid(
  env: SimEnvironment,
  manifest: ModuleManifest,
  id: string,
  data: Record<string, unknown>,
  payDate: Date = new Date("2026-12-15T12:00:00.000Z"),
): Promise<string> {
  const { record } = await createRecord(env.db, manifest, { id, data }, accountant);
  await executeTransition(env.db, manifest, {
    recordId: record.id,
    transitionId: "pay",
    actor: accountant,
    postingDate: payDate,
  });
  return record.id;
}

async function installmentEntries(env: SimEnvironment, moduleId: string, recordId: string) {
  const entries = await listJournalEntries(env.db, { moduleId, recordId });
  return entries
    .filter((e) => e.entry.transitionId === "amortize_period")
    .sort((a, b) => a.entry.postingDate.getTime() - b.entry.postingDate.getTime());
}

function debitTotal(entry: { lines: { side: string; amountCents: number }[] }): number {
  return entry.lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amountCents, 0);
}

function run(env: SimEnvironment, periodId: string, actor: Actor = accountant, dryRun = false) {
  return runScheduledTransitions(env.db, manifests, { periodId, actor, dryRun });
}

describe("straight-line schedules", () => {
  let env: SimEnvironment;

  beforeEach(async () => {
    env = await createSimEnvironment(manifests);
    await seedPeriods(env);
  });

  afterEach(async () => {
    await env.close();
  });

  it("computes installments with exact rounding and month counting", () => {
    expect(countMonthsInclusive(new Date("2027-01-01"), new Date("2027-03-31"))).toBe(3);
    expect(countMonthsInclusive(new Date("2027-01-15"), new Date("2027-01-20"))).toBe(1);
    expect(countMonthsInclusive(new Date("2027-05-01"), new Date("2027-01-01"))).toBe(1);
    expect(countMonthsInclusive(new Date("2026-11-01"), new Date("2027-02-28"))).toBe(4);

    const amounts: number[] = [];
    let posted = 0;
    for (let i = 0; i < 3; i += 1) {
      const next = computeStraightLineInstallment({
        totalCents: 100000,
        installments: 3,
        postedCents: posted,
        postedCount: i,
      });
      amounts.push(next.installmentCents);
      posted += next.installmentCents;
      expect(next.completes).toBe(i === 2);
    }
    expect(amounts).toEqual([33333, 33333, 33334]);
    // fewer cents than installments: post everything at once
    expect(
      computeStraightLineInstallment({
        totalCents: 2,
        installments: 3,
        postedCents: 0,
        postedCount: 0,
      }).installmentCents,
    ).toBe(2);
  });

  it("posts 33333/33333/33334 across periods, completes to completesTo, and is idempotent", async () => {
    const recordId = await createPrepaid(env, datedManifest, "pp_1", {
      ref: "INS-1",
      amountCents: 100000,
      coverageStart: "2027-01-01",
      coverageEnd: "2027-03-31",
    });

    const jan = await run(env, "p2027_01");
    expect(jan.executed).toEqual([
      {
        moduleId: "sched-prepaids",
        recordId,
        transitionId: "amortize_period",
        journalEntryId: expect.any(String),
        amountCents: 33333,
        completed: false,
      },
    ]);
    expect(jan.skipped).toEqual([]);

    const janAgain = await run(env, "p2027_01");
    expect(janAgain.executed).toEqual([]);
    expect(janAgain.skipped).toEqual([
      {
        moduleId: "sched-prepaids",
        recordId,
        transitionId: "amortize_period",
        reason: "already_posted_for_period",
      },
    ]);

    const feb = await run(env, "p2027_02");
    expect(feb.executed[0]?.amountCents).toBe(33333);
    expect((await getRecord(env.db, datedManifest, recordId)).state).toBe("prepaid");

    const mar = await run(env, "p2027_03");
    expect(mar.executed[0]).toMatchObject({ amountCents: 33334, completed: true });
    const record = await getRecord(env.db, datedManifest, recordId);
    expect(record.state).toBe("amortized");

    const entries = await installmentEntries(env, "sched-prepaids", recordId);
    expect(entries.map(debitTotal)).toEqual([33333, 33333, 33334]);
    expect(entries.map((e) => e.entry.postingDate.toISOString())).toEqual([
      "2027-01-31T23:59:59.999Z",
      "2027-02-28T23:59:59.999Z",
      "2027-03-31T23:59:59.999Z",
    ]);
    expect(entries.map((e) => e.entry.idempotencyKey)).toEqual(
      ["p2027_01", "p2027_02", "p2027_03"].map(
        (p) => `sched:sched-prepaids:${recordId}:amortize_period:${p}:amortize_gl:0`,
      ),
    );

    // The completed record is no longer in a `from` state: nothing is considered for April
    const apr = await run(env, "p2027_04");
    expect(apr.executed).toEqual([]);
    expect(apr.skipped).toEqual([]);

    await expect(
      executeTransition(env.db, datedManifest, {
        recordId,
        transitionId: "amortize_period",
        actor: accountant,
      }),
    ).rejects.toBeInstanceOf(InvalidStateTransitionError);

    await assertKernelInvariants(env.db, manifests);
  });

  it("throws SCHEDULE_COMPLETE after the last installment when there is no completesTo", async () => {
    const recordId = await createPrepaid(env, installmentManifest, "inst_1", {
      ref: "PLAN-1",
      amountCents: 1000,
      months: 2,
    });

    const first = await executeTransition(env.db, installmentManifest, {
      recordId,
      transitionId: "amortize_period",
      actor: controller,
      postingDate: new Date("2027-01-31T12:00:00.000Z"),
    });
    expect(first.schedule).toMatchObject({ installmentCents: 500, completes: false });
    const second = await executeTransition(env.db, installmentManifest, {
      recordId,
      transitionId: "amortize_period",
      actor: controller,
      postingDate: new Date("2027-02-28T12:00:00.000Z"),
    });
    expect(second.schedule).toMatchObject({ installmentCents: 500, completes: true });
    expect(second.record.state).toBe("prepaid");

    const attempt = executeTransition(env.db, installmentManifest, {
      recordId,
      transitionId: "amortize_period",
      actor: controller,
      postingDate: new Date("2027-03-31T12:00:00.000Z"),
    });
    await expect(attempt).rejects.toBeInstanceOf(ScheduleCompleteError);
    await expect(attempt).rejects.toBeInstanceOf(GuardViolationError);
    await expect(attempt).rejects.toMatchObject({ code: "SCHEDULE_COMPLETE", statusCode: 422 });

    const runResult = await run(env, "p2027_03");
    expect(runResult.skipped).toEqual([
      expect.objectContaining({ recordId, reason: "schedule_complete" }),
    ]);

    await assertKernelInvariants(env.db, manifests);
  });

  it("installmentsField variant rounds the remainder into the final installment", async () => {
    const recordId = await createPrepaid(env, installmentManifest, "inst_2", {
      ref: "PLAN-2",
      amountCents: 1001,
      months: 4,
    });
    const amounts: number[] = [];
    for (const periodId of PERIODS) {
      const result = await run(env, periodId);
      amounts.push(result.executed[0]?.amountCents ?? -1);
    }
    expect(amounts).toEqual([250, 250, 250, 251]);
    const entries = await installmentEntries(env, "sched-installments", recordId);
    expect(entries.map(debitTotal).reduce((a, b) => a + b, 0)).toBe(1001);
    await assertKernelInvariants(env.db, manifests);
  });

  it("dryRun computes amounts without writing anything", async () => {
    const recordId = await createPrepaid(env, datedManifest, "pp_dry", {
      ref: "INS-DRY",
      amountCents: 100000,
      coverageStart: "2027-01-01",
      coverageEnd: "2027-03-31",
    });
    const before = await env.db.select().from(journalEntries);
    const versionBefore = (await getRecord(env.db, datedManifest, recordId)).version;

    const dry = await run(env, "p2027_01", accountant, true);
    expect(dry.dryRun).toBe(true);
    expect(dry.executed).toEqual([
      {
        moduleId: "sched-prepaids",
        recordId,
        transitionId: "amortize_period",
        journalEntryId: null,
        amountCents: 33333,
        completed: false,
      },
    ]);
    const dryAgain = await run(env, "p2027_01", accountant, true);
    expect(dryAgain.executed[0]?.amountCents).toBe(33333);

    const after = await env.db.select().from(journalEntries);
    expect(after.length).toBe(before.length);
    expect((await getRecord(env.db, datedManifest, recordId)).version).toBe(versionBefore);

    // A real run afterwards still posts the first installment
    const real = await run(env, "p2027_01");
    expect(real.executed[0]?.amountCents).toBe(33333);
  });

  it("skips not_started, period_locked and forbidden records without throwing", async () => {
    const lateId = await createPrepaid(env, datedManifest, "pp_late", {
      ref: "INS-LATE",
      amountCents: 60000,
      coverageStart: "2027-02-01",
      coverageEnd: "2027-04-30",
    });

    const jan = await run(env, "p2027_01");
    expect(jan.executed).toEqual([]);
    expect(jan.skipped).toEqual([
      expect.objectContaining({ recordId: lateId, reason: "not_started" }),
    ]);

    await setFiscalPeriodStatus(env.db, "p2027_02", "locked", controller, "Month-end close");
    const febLocked = await run(env, "p2027_02");
    expect(febLocked.executed).toEqual([]);
    expect(febLocked.skipped).toEqual([
      expect.objectContaining({ recordId: lateId, reason: "period_locked" }),
    ]);
    const febLockedDry = await run(env, "p2027_02", accountant, true);
    expect(febLockedDry.skipped[0]?.reason).toBe("period_locked");

    await setFiscalPeriodStatus(env.db, "p2027_02", "open", controller, "Reopen");
    const forbidden = await run(env, "p2027_02", clerk);
    expect(forbidden.executed).toEqual([]);
    expect(forbidden.skipped).toEqual([
      expect.objectContaining({ recordId: lateId, reason: "forbidden" }),
    ]);

    const feb = await run(env, "p2027_02", controller);
    expect(feb.executed[0]).toMatchObject({ recordId: lateId, amountCents: 20000 });

    await expect(run(env, "p_missing")).rejects.toMatchObject({ code: "RECORD_NOT_FOUND" });
    await assertKernelInvariants(env.db, manifests);
  });

  it("never posts an installment into a period ending before the record's first posting", async () => {
    // Coverage starts in January, but the prepayment itself is only recorded on Feb 10.
    const recordId = await createPrepaid(
      env,
      datedManifest,
      "pp_paid_late",
      {
        ref: "INS-PAID-LATE",
        amountCents: 90000,
        coverageStart: "2027-01-01",
        coverageEnd: "2027-03-31",
      },
      new Date("2027-02-10T12:00:00.000Z"),
    );

    const jan = await run(env, "p2027_01");
    expect(jan.executed).toEqual([]);
    expect(jan.skipped).toEqual([
      expect.objectContaining({
        recordId,
        reason: "not_started",
        message: expect.stringContaining("first posting is 2027-02-10"),
      }),
    ]);
    const janDry = await run(env, "p2027_01", accountant, true);
    expect(janDry.skipped[0]?.reason).toBe("not_started");

    // February onward posts; the skipped January share rolls into the final installment.
    expect((await run(env, "p2027_02")).executed[0]).toMatchObject({ amountCents: 30000 });
    expect((await run(env, "p2027_03")).executed[0]).toMatchObject({ amountCents: 30000 });
    expect((await run(env, "p2027_04")).executed[0]).toMatchObject({
      amountCents: 30000,
      completed: true,
    });
    await assertKernelInvariants(env.db, manifests);
  });

  it("reversing an installment grows the remaining balance for later periods", async () => {
    const recordId = await createPrepaid(env, datedManifest, "pp_rev", {
      ref: "INS-REV",
      amountCents: 100000,
      coverageStart: "2027-01-01",
      coverageEnd: "2027-03-31",
    });
    await run(env, "p2027_01");
    const feb = await run(env, "p2027_02");
    const febEntryId = feb.executed[0]?.journalEntryId;
    expect(febEntryId).toBeTruthy();

    await reverseJournalEntry(env.db, {
      entryId: febEntryId as string,
      actor: accountant,
      reason: "Wrong amount",
    });

    // Feb stays idempotent even though its installment was reversed
    const febAgain = await run(env, "p2027_02");
    expect(febAgain.skipped[0]?.reason).toBe("already_posted_for_period");

    const mar = await run(env, "p2027_03");
    expect(mar.executed[0]).toMatchObject({ amountCents: 33333, completed: false });
    expect((await getRecord(env.db, datedManifest, recordId)).state).toBe("prepaid");

    const apr = await run(env, "p2027_04");
    expect(apr.executed[0]).toMatchObject({ amountCents: 33334, completed: true });
    expect((await getRecord(env.db, datedManifest, recordId)).state).toBe("amortized");

    await assertKernelInvariants(env.db, manifests);
  });

  it("orders results deterministically by moduleId then recordId", async () => {
    await createPrepaid(env, installmentManifest, "b_rec", {
      ref: "B",
      amountCents: 900,
      months: 3,
    });
    await createPrepaid(env, datedManifest, "z_rec", {
      ref: "Z",
      amountCents: 900,
      coverageStart: "2027-01-01",
      coverageEnd: "2027-03-31",
    });
    await createPrepaid(env, datedManifest, "a_rec", {
      ref: "A",
      amountCents: 900,
      coverageStart: "2027-01-01",
      coverageEnd: "2027-03-31",
    });
    const result = await run(env, "p2027_01", accountant, true);
    expect(result.executed.map((i) => `${i.moduleId}/${i.recordId}`)).toEqual([
      "sched-installments/b_rec",
      "sched-prepaids/a_rec",
      "sched-prepaids/z_rec",
    ]);
  });

  it("exposes POST /api/schedules/run using the request actor", async () => {
    await createPrepaid(env, datedManifest, "pp_http", {
      ref: "INS-HTTP",
      amountCents: 3000,
      coverageStart: "2027-01-01",
      coverageEnd: "2027-03-31",
    });
    const app = createKernelApp({ db: env.db, manifests });
    const post = (body: unknown, roles = "accountant") =>
      app.request("/api/schedules/run", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": "u_http",
          "x-tenon-actor-roles": roles,
        },
        body: JSON.stringify(body),
      });

    const dry = await post({ periodId: "p2027_01", dryRun: true });
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as ScheduledRunResult;
    expect(dryBody).toMatchObject({ periodId: "p2027_01", dryRun: true });
    expect(dryBody.executed[0]).toMatchObject({ amountCents: 1000, journalEntryId: null });

    const forbidden = (await (
      await post({ periodId: "p2027_01" }, "clerk")
    ).json()) as ScheduledRunResult;
    expect(forbidden.skipped[0]?.reason).toBe("forbidden");

    const real = (await (await post({ periodId: "p2027_01" })).json()) as ScheduledRunResult;
    expect(real.dryRun).toBe(false);
    expect(real.executed[0]?.journalEntryId).toEqual(expect.any(String));

    const bad = await post({ dryRun: true });
    expect(bad.status).toBe(400);
    const missing = await post({ periodId: "nope" });
    expect(missing.status).toBe(404);
  });
});

describe("straight-line schedules under the fuzz harness", () => {
  it("keeps kernel invariants and oracle predictions for scheduled self-loops", async () => {
    for (const manifest of manifests) {
      const summary = await runModuleFuzzSuite(manifest, { numRuns: 8, maxCommandsPerRun: 14 });
      expect(summary.runsExecuted).toBe(8);
    }
  });
});
