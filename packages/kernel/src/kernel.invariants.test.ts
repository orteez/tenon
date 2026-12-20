import {
  type AccountLedger,
  AccountNotFoundError,
  type Actor,
  type CashFlowStatement,
  type CloseFiscalPeriodResult,
  type DispatchOutboxResult,
  type FinancialStatements,
  InvalidStateTransitionError,
  type OutboxEventRow,
  PeriodLockedError,
  type PgBossLike,
  RbacError,
  RecordNotFoundError,
  type ReverseJournalEntryResult,
  type TrialBalance,
  UnbalancedLedgerError,
  ValidationError,
  closeFiscalPeriod,
  createFiscalPeriod,
  createInMemoryPgBoss,
  createKernelApp,
  createRecord,
  dispatchPendingOutboxEvents,
  executeTransition,
  getAccountLedger,
  getCashFlowStatement,
  getComparativeFinancialStatements,
  getFinancialStatements,
  getTrialBalance,
  listOutboxEvents,
  postJournalEntry,
  reverseJournalEntry,
  seedChartOfAccounts,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import { defineModule } from "@tenon/manifest-sdk";
import {
  InvariantViolationError,
  assertKernelInvariants,
  createSimEnvironment,
} from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";

const miniManifest = defineModule({
  id: "expense-claims",
  name: "Expense Claims",
  version: "1.0.0",
  description: "Minimal module for kernel invariant tests",
  entityName: "ExpenseClaim",
  tableName: "expense_claims",
  fields: [
    { name: "claimNumber", label: "Claim #", type: "string", required: true },
    { name: "amountCents", label: "Amount", type: "money", required: true },
  ],
  relations: [],
  roles: [
    { id: "employee", label: "Employee", permissions: ["read", "create", "update", "transition"] },
    { id: "controller", label: "Controller", permissions: ["read", "transition"] },
  ],
  chartOfAccounts: [
    { code: "6100", name: "Travel Expense", type: "expense", normalBalance: "debit" },
    { code: "1000", name: "Cash", type: "asset", normalBalance: "debit" },
  ],
  states: [
    { id: "draft", label: "Draft", initial: true, editableFields: ["amountCents"] },
    { id: "paid", label: "Paid", terminal: true },
  ],
  transitions: [
    {
      id: "reimburse",
      label: "Reimburse",
      from: ["draft"],
      to: "paid",
      allowedRoles: ["controller"],
      guards: [{ type: "field_positive", field: "amountCents" }],
      ledgerHooks: [
        {
          id: "pay_expense",
          descriptionTemplate: "Reimburse {{claimNumber}}",
          entries: [
            { accountCode: "6100", side: "debit", amount: { kind: "field", field: "amountCents" } },
            {
              accountCode: "1000",
              side: "credit",
              amount: { kind: "field", field: "amountCents" },
            },
          ],
        },
      ],
    },
  ],
  surfaces: {
    web: {
      primitives: ["CollectionView", "RecordDetail", "StateActionBar"],
      collection: { title: "Expense Claims", columns: ["claimNumber", "amountCents", "state"] },
      detail: {
        titleField: "claimNumber",
        sections: [{ id: "main", title: "Claim", fields: ["claimNumber", "amountCents"] }],
      },
    },
  },
});

const employee: Actor = { id: "emp_1", roles: ["employee"] };
const controller: Actor = { id: "ctrl_1", roles: ["controller"] };

describe("@tenon/kernel core invariants", () => {
  it("rejects unbalanced and non-positive journal entries at the ledger boundary", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await expect(
        postJournalEntry(env.db, {
          moduleId: miniManifest.id,
          recordId: "rec_1",
          transitionId: "reimburse",
          postingDate: new Date("2026-06-01T00:00:00.000Z"),
          description: "Unbalanced",
          actorId: controller.id,
          lines: [
            { accountCode: "6100", side: "debit", amountCents: 1000 },
            { accountCode: "1000", side: "credit", amountCents: 999 },
          ],
        }),
      ).rejects.toBeInstanceOf(UnbalancedLedgerError);

      await expect(
        postJournalEntry(env.db, {
          moduleId: miniManifest.id,
          recordId: "rec_1",
          transitionId: "reimburse",
          postingDate: new Date("2026-06-01T00:00:00.000Z"),
          description: "Zero amount",
          actorId: controller.id,
          lines: [
            { accountCode: "6100", side: "debit", amountCents: 0 },
            { accountCode: "1000", side: "credit", amountCents: 0 },
          ],
        }),
      ).rejects.toBeInstanceOf(UnbalancedLedgerError);

      const report = await assertKernelInvariants(env.db, [miniManifest]);
      expect(report.journalEntryCount).toBe(0);
      expect(report.outboxEventCount).toBe(0);
    } finally {
      await env.close();
    }
  });

  it("enforces idempotency, schema validation, and serves manifest routes via Hono", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await expect(
        createRecord(
          env.db,
          miniManifest,
          { data: { claimNumber: "", amountCents: 500 } },
          employee,
        ),
      ).rejects.toBeInstanceOf(ValidationError);

      const app = createKernelApp({
        db: env.db,
        manifests: [miniManifest],
        defaultActor: employee,
      });

      const createRes = await app.request("/api/modules/expense-claims/records", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": employee.id,
          "x-tenon-actor-roles": "employee",
        },
        body: JSON.stringify({ data: { claimNumber: "EXP-100", amountCents: 4200 } }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { record: { id: string } };

      // Unauthorized transition via HTTP -> 403 and no outbox event emitted
      const deniedRes = await app.request(
        `/api/modules/expense-claims/records/${created.record.id}/transitions/reimburse`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenon-actor-id": employee.id,
            "x-tenon-actor-roles": "employee",
          },
          body: JSON.stringify({}),
        },
      );
      expect(deniedRes.status).toBe(403);
      expect(await listOutboxEvents(env.db)).toHaveLength(0);

      // Authorized transition
      const trResult = await executeTransition(env.db, miniManifest, {
        recordId: created.record.id,
        transitionId: "reimburse",
        actor: controller,
        idempotencyKey: "reimb_exp_100",
      });
      expect(trResult.record.state).toBe("paid");
      expect(trResult.outboxEvent.topic).toBe("tenon.transition.executed");
      expect(trResult.outboxEvent.auditLogId).toBe(trResult.auditLog.id);
      expect(trResult.outboxEvent.idempotencyKey).toBe("reimb_exp_100:outbox");
      expect(trResult.outboxEvent.status).toBe("pending");
      expect(trResult.outboxEvent.payload).toEqual({
        moduleId: "expense-claims",
        recordId: created.record.id,
        transitionId: "reimburse",
        fromState: "draft",
        toState: "paid",
        actorId: controller.id,
        journalEntryIds: trResult.journalEntries.map((j) => j.entry.id),
      });

      const tbRes = await app.request("/api/ledger/trial-balance");
      expect(tbRes.status).toBe(200);
      const tb = (await tbRes.json()) as { isBalanced: boolean; totalDebitCents: number };
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(4200);

      // GET /api/ledger/statements
      const stmtRes = await app.request("/api/ledger/statements");
      expect(stmtRes.status).toBe(200);
      const stmt = (await stmtRes.json()) as FinancialStatements;
      expect(stmt.incomeStatement.totalRevenueCents).toBe(0);
      expect(stmt.incomeStatement.totalExpenseCents).toBe(4200);
      expect(stmt.incomeStatement.netIncomeCents).toBe(-4200);
      expect(stmt.balanceSheet.totalAssetsCents).toBe(-4200);
      expect(stmt.balanceSheet.retainedEarningsCents).toBe(-4200);
      expect(stmt.balanceSheet.totalLiabilitiesAndEquityCents).toBe(-4200);
      expect(stmt.balanceSheet.equationHolds).toBe(true);

      // GET /api/outbox
      const outboxRes = await app.request("/api/outbox");
      expect(outboxRes.status).toBe(200);
      const outboxBody = (await outboxRes.json()) as { events: OutboxEventRow[] };
      expect(outboxBody.events).toHaveLength(1);
      expect(outboxBody.events[0]?.id).toBe(trResult.outboxEvent.id);
      expect(outboxBody.events[0]?.status).toBe("pending");

      const report = await assertKernelInvariants(env.db, [miniManifest]);
      expect(report.outboxEventCount).toBe(1);
    } finally {
      await env.close();
    }
  });

  it("dispatches pending outbox events FIFO via PgBossLike with retry and dead-letter handling", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      const rec1 = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-201", amountCents: 1500 } },
        employee,
      );
      const tr1 = await executeTransition(env.db, miniManifest, {
        recordId: rec1.record.id,
        transitionId: "reimburse",
        actor: controller,
        idempotencyKey: "key_201",
      });

      const rec2 = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-202", amountCents: 2500 } },
        employee,
      );
      const tr2 = await executeTransition(env.db, miniManifest, {
        recordId: rec2.record.id,
        transitionId: "reimburse",
        actor: controller,
      });

      // Default idempotencyKey format when caller omits idempotencyKey
      expect(tr2.outboxEvent.idempotencyKey).toBe(`out_${tr2.auditLog.id}`);

      // 1. Success path: FIFO dispatch with singletonKey + retryLimit
      const sentCalls: Array<{
        queue: string;
        data: Record<string, unknown>;
        options?: { singletonKey?: string; retryLimit?: number };
      }> = [];
      const okBoss: PgBossLike = {
        async send(queue, data, options) {
          sentCalls.push({ queue, data, options });
          return `job_${sentCalls.length}`;
        },
      };

      const dispatchRes = await dispatchPendingOutboxEvents(env.db, okBoss, { batchSize: 10 });
      expect(dispatchRes).toEqual({ dispatched: 2, failed: 0, scanned: 2 });
      expect(sentCalls).toHaveLength(2);
      expect(sentCalls[0]?.queue).toBe("tenon.transition.executed");
      expect(sentCalls[0]?.data.recordId).toBe(rec1.record.id);
      expect(sentCalls[0]?.options).toEqual({
        singletonKey: tr1.outboxEvent.idempotencyKey,
        retryLimit: 5,
      });
      expect(sentCalls[1]?.data.recordId).toBe(rec2.record.id);

      const dispatchedEvents = await listOutboxEvents(env.db, { status: "dispatched" });
      expect(dispatchedEvents).toHaveLength(2);
      for (const evt of dispatchedEvents) {
        expect(evt.dispatchedAt).toBeInstanceOf(Date);
        expect(evt.lastError).toBeNull();
        expect(evt.attempts).toBe(1);
      }

      // Re-running dispatcher finds 0 pending events
      const emptyRes = await dispatchPendingOutboxEvents(env.db, okBoss);
      expect(emptyRes).toEqual({ dispatched: 0, failed: 0, scanned: 0 });

      // 2. Retry and permanent failure after 5 attempts
      const rec3 = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-203", amountCents: 3500 } },
        employee,
      );
      await executeTransition(env.db, miniManifest, {
        recordId: rec3.record.id,
        transitionId: "reimburse",
        actor: controller,
      });

      const failingBoss: PgBossLike = {
        async send() {
          throw new Error("pg-boss connection refused");
        },
      };

      for (let attempt = 1; attempt <= 4; attempt++) {
        const res = await dispatchPendingOutboxEvents(env.db, failingBoss);
        expect(res).toEqual({ dispatched: 0, failed: 1, scanned: 1 });
        const pendingRows = await listOutboxEvents(env.db, { status: "pending" });
        expect(pendingRows).toHaveLength(1);
        expect(pendingRows[0]?.attempts).toBe(attempt);
        expect(pendingRows[0]?.lastError).toBe("pg-boss connection refused");
        expect(pendingRows[0]?.dispatchedAt).toBeNull();
      }

      // 5th failure transitions status to "failed"
      const fifthRes = await dispatchPendingOutboxEvents(env.db, failingBoss);
      expect(fifthRes).toEqual({ dispatched: 0, failed: 1, scanned: 1 });

      const failedRows = await listOutboxEvents(env.db, { status: "failed" });
      expect(failedRows).toHaveLength(1);
      expect(failedRows[0]?.attempts).toBe(5);
      expect(failedRows[0]?.lastError).toBe("pg-boss connection refused");

      // Subsequent polls skip failed events
      const sixthRes = await dispatchPendingOutboxEvents(env.db, failingBoss);
      expect(sixthRes).toEqual({ dispatched: 0, failed: 0, scanned: 0 });

      const report = await assertKernelInvariants(env.db, [miniManifest]);
      expect(report.outboxEventCount).toBe(3);
    } finally {
      await env.close();
    }
  });

  it("computes live financial statements satisfying Assets = Liabilities + Equity + Net Income and enforces outbox atomicity", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await seedChartOfAccounts(env.db, [
        { code: "1200", name: "Accounts Receivable", type: "asset", normalBalance: "debit" },
        { code: "2000", name: "Accounts Payable", type: "liability", normalBalance: "credit" },
        { code: "3000", name: "Owner Equity", type: "equity", normalBalance: "credit" },
        { code: "4000", name: "Services Revenue", type: "revenue", normalBalance: "credit" },
      ]);

      const rec = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-301", amountCents: 3000 } },
        employee,
      );

      // Capital contribution: DR Cash 50,000 / CR Owner Equity 50,000
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "seed_capital",
        postingDate: new Date("2026-06-01T00:00:00.000Z"),
        description: "Initial capital",
        actorId: controller.id,
        lines: [
          { accountCode: "1000", side: "debit", amountCents: 50_000 },
          { accountCode: "3000", side: "credit", amountCents: 50_000 },
        ],
      });

      // Revenue earned on credit: DR AR 20,000 / CR Revenue 20,000
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "seed_revenue",
        postingDate: new Date("2026-06-02T00:00:00.000Z"),
        description: "Client billing",
        actorId: controller.id,
        lines: [
          { accountCode: "1200", side: "debit", amountCents: 20_000 },
          { accountCode: "4000", side: "credit", amountCents: 20_000 },
        ],
      });

      // Accrued payable: DR Travel Expense 5,000 / CR AP 5,000
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "seed_ap",
        postingDate: new Date("2026-06-03T00:00:00.000Z"),
        description: "Vendor invoice",
        actorId: controller.id,
        lines: [
          { accountCode: "6100", side: "debit", amountCents: 5_000 },
          { accountCode: "2000", side: "credit", amountCents: 5_000 },
        ],
      });

      // Real transition: DR Travel Expense 3,000 / CR Cash 3,000
      await executeTransition(env.db, miniManifest, {
        recordId: rec.record.id,
        transitionId: "reimburse",
        actor: controller,
      });

      const statements = await getFinancialStatements(env.db);

      // Income Statement: Revenue 20,000 - Expense (5,000 + 3,000) = Net Income 12,000
      expect(statements.incomeStatement.totalRevenueCents).toBe(20_000);
      expect(statements.incomeStatement.totalExpenseCents).toBe(8_000);
      expect(statements.incomeStatement.netIncomeCents).toBe(12_000);

      // Balance Sheet: Assets (Cash 47,000 + AR 20,000 = 67,000)
      //                = Liabilities (5,000) + Equity (50,000) + Retained Earnings (12,000) = 67,000
      expect(statements.balanceSheet.totalAssetsCents).toBe(67_000);
      expect(statements.balanceSheet.totalLiabilitiesCents).toBe(5_000);
      expect(statements.balanceSheet.totalEquityCents).toBe(50_000);
      expect(statements.balanceSheet.retainedEarningsCents).toBe(12_000);
      expect(statements.balanceSheet.totalLiabilitiesAndEquityCents).toBe(67_000);
      expect(statements.balanceSheet.equationHolds).toBe(true);

      await assertKernelInvariants(env.db, [miniManifest]);

      // Outbox atomicity invariant catches deleted outbox row
      await env.pglite.exec("DELETE FROM outbox_events;");
      await expect(assertKernelInvariants(env.db, [miniManifest])).rejects.toBeInstanceOf(
        InvariantViolationError,
      );
    } finally {
      await env.close();
    }
  });

  it("enforces immutable reversing journal entries, RBAC, period locks, and the reversal mirror invariant", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      const accountant: Actor = { id: "acct_1", roles: ["accountant"] };
      const rec = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-401", amountCents: 6400 } },
        employee,
      );
      const tr = await executeTransition(env.db, miniManifest, {
        recordId: rec.record.id,
        transitionId: "reimburse",
        actor: controller,
      });

      const originalEntry = tr.journalEntries[0];
      expect(originalEntry).toBeDefined();
      if (!originalEntry) {
        throw new Error("Expected posted journal entry");
      }

      // RBAC denial for unauthorized actor
      await expect(
        reverseJournalEntry(env.db, {
          entryId: originalEntry.entry.id,
          actor: employee,
          reason: "Unauthorized reversal",
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Empty reason rejected
      await expect(
        reverseJournalEntry(env.db, {
          entryId: originalEntry.entry.id,
          actor: accountant,
          reason: "   ",
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      // Missing entry rejected
      await expect(
        reverseJournalEntry(env.db, {
          entryId: "je_nonexistent",
          actor: accountant,
          reason: "Entry does not exist",
        }),
      ).rejects.toBeInstanceOf(RecordNotFoundError);

      // Locked fiscal period blocks reversal posting
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", controller, "Freeze GL");
      await expect(
        reverseJournalEntry(env.db, {
          entryId: originalEntry.entry.id,
          actor: accountant,
          reason: "Attempt during locked period",
          postingDate: new Date("2026-06-15T00:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Reopen soft-locked period and reverse cleanly
      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", controller, "Reopen GL");
      const rev = await reverseJournalEntry(env.db, {
        entryId: originalEntry.entry.id,
        actor: accountant,
        reason: "Duplicate expense claim",
        postingDate: new Date("2026-06-15T00:00:00.000Z"),
      });

      expect(rev.originalEntryId).toBe(originalEntry.entry.id);
      expect(rev.reversingEntry.entry.reversedEntryId).toBe(originalEntry.entry.id);
      expect(rev.reversingEntry.entry.moduleId).toBe("kernel:ledger");
      expect(rev.reversingEntry.entry.recordId).toBe(originalEntry.entry.id);
      expect(rev.reversingEntry.lines).toHaveLength(2);
      expect(rev.reversingEntry.lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            accountCode: "6100",
            side: "credit",
            amountCents: 6400,
          }),
          expect.objectContaining({
            accountCode: "1000",
            side: "debit",
            amountCents: 6400,
          }),
        ]),
      );
      for (const line of rev.reversingEntry.lines) {
        expect(line.memo).toMatch(/^Reversal: /);
      }

      expect(rev.auditLog.action).toBe("reversal");
      expect(rev.auditLog.journalEntryId).toBe(rev.reversingEntry.entry.id);
      expect(rev.auditLog.reason).toBe("Duplicate expense claim");
      expect(rev.outboxEvent.topic).toBe("tenon.ledger.reversed");
      expect(rev.outboxEvent.idempotencyKey).toBe(`rev_${originalEntry.entry.id}`);
      expect(rev.outboxEvent.auditLogId).toBe(rev.auditLog.id);

      // Net balances on 6100 and 1000 return to zero
      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.accounts.find((a) => a.code === "6100")?.netBalanceCents).toBe(0);
      expect(tb.accounts.find((a) => a.code === "1000")?.netBalanceCents).toBe(0);

      // Double-reversal rejected
      await expect(
        reverseJournalEntry(env.db, {
          entryId: originalEntry.entry.id,
          actor: controller,
          reason: "Second reversal attempt",
        }),
      ).rejects.toBeInstanceOf(InvalidStateTransitionError);

      // All kernel invariants including Reversal Mirror Invariant hold
      const report = await assertKernelInvariants(env.db, [miniManifest]);
      expect(report.journalEntryCount).toBe(2);
      expect(report.outboxEventCount).toBe(2);

      // Reversal Mirror Invariant catches tampered reversing lines (still balanced, wrong sides)
      await env.pglite.exec(`
        UPDATE journal_lines
        SET side = CASE WHEN side = 'debit' THEN 'credit' ELSE 'debit' END
        WHERE journal_entry_id = '${rev.reversingEntry.entry.id}';
      `);
      await expect(assertKernelInvariants(env.db, [miniManifest])).rejects.toBeInstanceOf(
        InvariantViolationError,
      );
    } finally {
      await env.close();
    }
  });

  it("closes fiscal periods permanently into 3100 Retained Earnings, zeroes P&L, and blocks reopening", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await seedChartOfAccounts(env.db, [
        { code: "1200", name: "Accounts Receivable", type: "asset", normalBalance: "debit" },
        { code: "2000", name: "Accounts Payable", type: "liability", normalBalance: "credit" },
        { code: "3000", name: "Owner Equity", type: "equity", normalBalance: "credit" },
        { code: "4000", name: "Services Revenue", type: "revenue", normalBalance: "credit" },
      ]);

      const rec = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-501", amountCents: 8000 } },
        employee,
      );

      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "seed_capital",
        postingDate: new Date("2026-06-01T00:00:00.000Z"),
        description: "Initial capital",
        actorId: controller.id,
        lines: [
          { accountCode: "1000", side: "debit", amountCents: 50_000 },
          { accountCode: "3000", side: "credit", amountCents: 50_000 },
        ],
      });

      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "seed_revenue",
        postingDate: new Date("2026-06-02T00:00:00.000Z"),
        description: "Client revenue",
        actorId: controller.id,
        lines: [
          { accountCode: "1200", side: "debit", amountCents: 20_000 },
          { accountCode: "4000", side: "credit", amountCents: 20_000 },
        ],
      });

      await executeTransition(env.db, miniManifest, {
        recordId: rec.record.id,
        transitionId: "reimburse",
        actor: controller,
      });

      // RBAC denial for unauthorized actor
      await expect(
        closeFiscalPeriod(env.db, {
          periodId: env.defaultPeriodId,
          actor: employee,
          reason: "Unauthorized close",
        }),
      ).rejects.toBeInstanceOf(RbacError);

      // Missing period rejected
      await expect(
        closeFiscalPeriod(env.db, {
          periodId: "fy_missing",
          actor: controller,
        }),
      ).rejects.toBeInstanceOf(RecordNotFoundError);

      // Close period: Net Income = 20,000 - 8,000 = 12,000 -> transferred to 3100 Retained Earnings
      const closed = await closeFiscalPeriod(env.db, {
        periodId: env.defaultPeriodId,
        actor: controller,
        reason: "Year-end close",
      });

      expect(closed.period.status).toBe("closed");
      expect(closed.period.lockedBy).toBe(controller.id);
      expect(closed.period.lockedAt).toBeInstanceOf(Date);
      expect(closed.closingEntry).not.toBeNull();
      expect(closed.closingEntry?.entry.moduleId).toBe("kernel:fiscal_periods");
      expect(closed.closingEntry?.entry.recordId).toBe(env.defaultPeriodId);
      expect(closed.closingEntry?.entry.transitionId).toBe("period_close");
      expect(closed.closingEntry?.lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ accountCode: "4000", side: "debit", amountCents: 20_000 }),
          expect.objectContaining({ accountCode: "6100", side: "credit", amountCents: 8_000 }),
          expect.objectContaining({ accountCode: "3100", side: "credit", amountCents: 12_000 }),
        ]),
      );
      expect(closed.auditLog.action).toBe("period_close");
      expect(closed.outboxEvent.topic).toBe("tenon.period.closed");
      expect(closed.outboxEvent.auditLogId).toBe(closed.auditLog.id);

      // Financial statements after close: P&L is zeroed, Equity includes 3100 Retained Earnings = 12,000
      const statements = await getFinancialStatements(env.db);
      expect(statements.incomeStatement.totalRevenueCents).toBe(0);
      expect(statements.incomeStatement.totalExpenseCents).toBe(0);
      expect(statements.incomeStatement.netIncomeCents).toBe(0);
      expect(statements.balanceSheet.totalAssetsCents).toBe(62_000);
      expect(statements.balanceSheet.totalEquityCents).toBe(62_000);
      expect(
        statements.balanceSheet.equityAccounts.find((a) => a.code === "3100")?.balanceCents,
      ).toBe(12_000);
      expect(statements.balanceSheet.retainedEarningsCents).toBe(0);
      expect(statements.balanceSheet.equationHolds).toBe(true);

      // Reopening a permanently closed period is rejected
      await expect(
        setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", controller, "Try reopen"),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Closing an already closed period is rejected
      await expect(
        closeFiscalPeriod(env.db, { periodId: env.defaultPeriodId, actor: controller }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      // Net Loss close test in a separate subsequent open period
      const nextPeriod = await createFiscalPeriod(env.db, {
        id: "fy_2036",
        name: "FY 2036",
        startDate: new Date("2036-01-01T00:00:00.000Z"),
        endDate: new Date("2036-12-31T23:59:59.999Z"),
        status: "open",
      });
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "next_year_expense",
        postingDate: new Date("2036-03-15T00:00:00.000Z"),
        description: "2036 travel",
        actorId: controller.id,
        lines: [
          { accountCode: "6100", side: "debit", amountCents: 2_000 },
          { accountCode: "1000", side: "credit", amountCents: 2_000 },
        ],
      });

      const lossClose = await closeFiscalPeriod(env.db, {
        periodId: nextPeriod.id,
        actor: controller,
        reason: "Close FY 2036 with net loss",
      });
      expect(lossClose.closingEntry?.lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ accountCode: "6100", side: "credit", amountCents: 2_000 }),
          expect.objectContaining({ accountCode: "3100", side: "debit", amountCents: 2_000 }),
        ]),
      );

      const postLossStatements = await getFinancialStatements(env.db);
      expect(postLossStatements.incomeStatement.netIncomeCents).toBe(0);
      expect(
        postLossStatements.balanceSheet.equityAccounts.find((a) => a.code === "3100")?.balanceCents,
      ).toBe(10_000);
      expect(postLossStatements.balanceSheet.equationHolds).toBe(true);

      await assertKernelInvariants(env.db, [miniManifest]);
    } finally {
      await env.close();
    }
  });

  it("exposes HTTP endpoints for journal reversal, period close, and live outbox dispatch", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      const memBoss = createInMemoryPgBoss();
      const app = createKernelApp({
        db: env.db,
        manifests: [miniManifest],
        defaultActor: employee,
        boss: memBoss.boss,
      });

      // Create and reimburse an expense claim via HTTP
      const createRes = await app.request("/api/modules/expense-claims/records", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": employee.id,
          "x-tenon-actor-roles": "employee",
        },
        body: JSON.stringify({ data: { claimNumber: "EXP-601", amountCents: 3500 } }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { record: { id: string } };

      const trRes = await app.request(
        `/api/modules/expense-claims/records/${created.record.id}/transitions/reimburse`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenon-actor-id": controller.id,
            "x-tenon-actor-roles": "controller",
          },
          body: JSON.stringify({ reason: "Approved reimbursement" }),
        },
      );
      expect(trRes.status).toBe(200);
      const trBody = (await trRes.json()) as {
        journalEntries: Array<{ entry: { id: string } }>;
      };
      const entryId = trBody.journalEntries[0]?.entry.id;
      expect(entryId).toBeDefined();
      if (!entryId) {
        throw new Error("Expected journal entry id");
      }

      // POST /api/ledger/entries/:id/reverse - unauthorized actor denied (403)
      const revDenied = await app.request(`/api/ledger/entries/${entryId}/reverse`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": employee.id,
          "x-tenon-actor-roles": "employee",
        },
        body: JSON.stringify({ reason: "Not allowed" }),
      });
      expect(revDenied.status).toBe(403);

      // POST /api/ledger/entries/:id/reverse - controller succeeds (201)
      const revRes = await app.request(`/api/ledger/entries/${entryId}/reverse`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": controller.id,
          "x-tenon-actor-roles": "controller",
        },
        body: JSON.stringify({
          reason: "Reversing erroneous claim",
          postingDate: "2026-06-20T00:00:00.000Z",
        }),
      });
      expect(revRes.status).toBe(201);
      const revBody = (await revRes.json()) as ReverseJournalEntryResult;
      expect(revBody.originalEntryId).toBe(entryId);
      expect(revBody.reversingEntry.entry.reversedEntryId).toBe(entryId);
      expect(revBody.outboxEvent.topic).toBe("tenon.ledger.reversed");

      // Double reversal via HTTP returns 409
      const doubleRev = await app.request(`/api/ledger/entries/${entryId}/reverse`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": controller.id,
          "x-tenon-actor-roles": "controller",
        },
        body: JSON.stringify({ reason: "Second reversal" }),
      });
      expect(doubleRev.status).toBe(409);

      // POST /api/periods/:id/close - unauthorized actor denied (403)
      const closeDenied = await app.request(`/api/periods/${env.defaultPeriodId}/close`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": employee.id,
          "x-tenon-actor-roles": "employee",
        },
        body: JSON.stringify({ reason: "Unauthorized close" }),
      });
      expect(closeDenied.status).toBe(403);

      // POST /api/periods/:id/close - controller succeeds (200)
      const closeRes = await app.request(`/api/periods/${env.defaultPeriodId}/close`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": controller.id,
          "x-tenon-actor-roles": "controller",
        },
        body: JSON.stringify({ reason: "Month-end close" }),
      });
      expect(closeRes.status).toBe(200);
      const closeBody = (await closeRes.json()) as CloseFiscalPeriodResult;
      expect(closeBody.period.status).toBe("closed");
      expect(closeBody.closingEntry).toBeNull();
      expect(closeBody.outboxEvent.topic).toBe("tenon.period.closed");

      // PATCH /api/periods/:id cannot reopen closed period (423)
      const reopenRes = await app.request(`/api/periods/${env.defaultPeriodId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": controller.id,
          "x-tenon-actor-roles": "controller",
        },
        body: JSON.stringify({ status: "open", reason: "Reopen attempt" }),
      });
      expect(reopenRes.status).toBe(423);

      // POST /api/outbox/dispatch drains all 3 pending events via createInMemoryPgBoss()
      const dispatchRes = await app.request("/api/outbox/dispatch", {
        method: "POST",
      });
      expect(dispatchRes.status).toBe(200);
      const dispatchBody = (await dispatchRes.json()) as DispatchOutboxResult;
      expect(dispatchBody).toEqual({ dispatched: 3, failed: 0, scanned: 3 });

      expect(memBoss.sent).toHaveLength(3);
      expect(memBoss.sent.map((m) => m.queue)).toEqual([
        "tenon.transition.executed",
        "tenon.ledger.reversed",
        "tenon.period.closed",
      ]);

      // Subsequent dispatch returns zeros
      const secondDispatch = await app.request("/api/outbox/dispatch", {
        method: "POST",
      });
      expect(secondDispatch.status).toBe(200);
      expect(await secondDispatch.json()).toEqual({ dispatched: 0, failed: 0, scanned: 0 });

      const report = await assertKernelInvariants(env.db, [miniManifest]);
      expect(report.outboxEventCount).toBe(3);
    } finally {
      await env.close();
    }
  });

  it("reconciles an empty ledger on the Direct-Method Cash Flow Statement", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      const cashFlow = await getCashFlowStatement(env.db);
      expect(cashFlow).toEqual({
        cashAccountCode: "1000",
        operatingActivities: [],
        investingActivities: [],
        financingActivities: [],
        netOperatingCents: 0,
        netInvestingCents: 0,
        netFinancingCents: 0,
        netCashChangeCents: 0,
        beginningCashCents: 0,
        endingCashCents: 0,
        balanceSheetCashCents: 0,
        reconcilesWithBalanceSheet: true,
      });

      const missingAcct = await getCashFlowStatement(env.db, "1099");
      expect(missingAcct.cashAccountCode).toBe("1099");
      expect(missingAcct.endingCashCents).toBe(0);
      expect(missingAcct.balanceSheetCashCents).toBe(0);
      expect(missingAcct.reconcilesWithBalanceSheet).toBe(true);

      const statements = await getFinancialStatements(env.db);
      expect(statements.cashFlowStatement).toEqual(cashFlow);

      await assertKernelInvariants(env.db, [miniManifest]);
    } finally {
      await env.close();
    }
  });

  it("classifies operating, investing (1500/1510), and financing (3000) cash flows, nets reversals cleanly, and serves GET /api/ledger/cash-flow", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await seedChartOfAccounts(env.db, [
        { code: "1010", name: "Cash - Petty", type: "asset", normalBalance: "debit" },
        { code: "1200", name: "Accounts Receivable", type: "asset", normalBalance: "debit" },
        { code: "1500", name: "Equipment", type: "asset", normalBalance: "debit" },
        { code: "1510", name: "Leasehold Improvements", type: "asset", normalBalance: "debit" },
        { code: "3000", name: "Owner Equity", type: "equity", normalBalance: "credit" },
        { code: "4000", name: "Product Revenue", type: "revenue", normalBalance: "credit" },
      ]);

      const rec = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-701", amountCents: 4_000 } },
        employee,
      );

      // Financing inflow: DR 1000 Cash / CR 3000 Owner Equity (+100,000)
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "capital_contribution",
        postingDate: new Date("2026-06-01T00:00:00.000Z"),
        description: "Seed equity funding",
        actorId: controller.id,
        lines: [
          { accountCode: "1000", side: "debit", amountCents: 100_000 },
          { accountCode: "3000", side: "credit", amountCents: 100_000 },
        ],
      });

      // Investing outflow: DR 1500 Equipment / CR 1000 Cash (-25,000)
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "buy_equipment",
        postingDate: new Date("2026-06-02T00:00:00.000Z"),
        description: "Purchase server rack",
        actorId: controller.id,
        lines: [
          { accountCode: "1500", side: "debit", amountCents: 25_000 },
          { accountCode: "1000", side: "credit", amountCents: 25_000 },
        ],
      });

      // Investing outflow to be reversed: DR 1510 Leasehold Improvements / CR 1000 Cash (-12,000)
      const improvementsEntry = await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "buy_improvements",
        postingDate: new Date("2026-06-03T00:00:00.000Z"),
        description: "Erroneous leasehold charge",
        actorId: controller.id,
        lines: [
          { accountCode: "1510", side: "debit", amountCents: 12_000 },
          { accountCode: "1000", side: "credit", amountCents: 12_000 },
        ],
      });

      // Reverse the 1510 investing entry (+12,000 in investing, netting the pair to 0)
      await reverseJournalEntry(env.db, {
        entryId: improvementsEntry.entry.id,
        actor: controller,
        reason: "Duplicate vendor charge",
        postingDate: new Date("2026-06-04T00:00:00.000Z"),
      });

      // Operating inflow: DR 1000 Cash / CR 4000 Product Revenue (+30,000)
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "cash_sale",
        postingDate: new Date("2026-06-05T00:00:00.000Z"),
        description: "Direct cash sale",
        actorId: controller.id,
        lines: [
          { accountCode: "1000", side: "debit", amountCents: 30_000 },
          { accountCode: "4000", side: "credit", amountCents: 30_000 },
        ],
      });

      // Operating outflow via transition: DR 6100 Travel Expense / CR 1000 Cash (-4,000)
      await executeTransition(env.db, miniManifest, {
        recordId: rec.record.id,
        transitionId: "reimburse",
        actor: controller,
        postingDate: new Date("2026-06-06T00:00:00.000Z"),
      });

      // Non-cash entry should be excluded: DR 1200 AR / CR 4000 Revenue
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "credit_sale",
        postingDate: new Date("2026-06-07T00:00:00.000Z"),
        description: "Credit sale on account",
        actorId: controller.id,
        lines: [
          { accountCode: "1200", side: "debit", amountCents: 15_000 },
          { accountCode: "4000", side: "credit", amountCents: 15_000 },
        ],
      });

      // Zero-net cash-to-cash entry on 1000 should be skipped
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "wash_cash",
        postingDate: new Date("2026-06-08T00:00:00.000Z"),
        description: "Internal cash wash",
        actorId: controller.id,
        lines: [
          { accountCode: "1000", side: "debit", amountCents: 5_000 },
          { accountCode: "1000", side: "credit", amountCents: 5_000 },
        ],
      });

      // Separate cash account activity (1010) must not leak into 1000 cash flow
      await postJournalEntry(env.db, {
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        transitionId: "fund_petty_cash",
        postingDate: new Date("2026-06-09T00:00:00.000Z"),
        description: "Petty cash transfer",
        actorId: controller.id,
        lines: [
          { accountCode: "1010", side: "debit", amountCents: 2_000 },
          { accountCode: "1000", side: "credit", amountCents: 2_000 },
        ],
      });

      const app = createKernelApp({
        db: env.db,
        manifests: [miniManifest],
        defaultActor: employee,
      });

      const cfRes = await app.request("/api/ledger/cash-flow");
      expect(cfRes.status).toBe(200);
      const cf = (await cfRes.json()) as CashFlowStatement;

      expect(cf.cashAccountCode).toBe("1000");

      // Financing: +100,000 (3000 Owner Equity)
      expect(cf.financingActivities).toHaveLength(1);
      expect(cf.financingActivities[0]).toMatchObject({
        counterAccountCode: "3000",
        counterAccountName: "Owner Equity",
        category: "financing",
        amountCents: 100_000,
      });
      expect(cf.netFinancingCents).toBe(100_000);

      // Investing: -25,000 (1500) - 12,000 (1510) + 12,000 (reversal of 1510) = -25,000
      expect(cf.investingActivities).toHaveLength(3);
      expect(cf.investingActivities.map((i) => [i.counterAccountCode, i.amountCents])).toEqual([
        ["1500", -25_000],
        ["1510", -12_000],
        ["1510", 12_000],
      ]);
      expect(cf.netInvestingCents).toBe(-25_000);

      // Operating: +30,000 (4000) - 4,000 (6100) - 2,000 (1010 petty cash transfer) = +24,000
      expect(cf.operatingActivities).toHaveLength(3);
      expect(cf.operatingActivities.map((i) => [i.counterAccountCode, i.amountCents])).toEqual([
        ["4000", 30_000],
        ["6100", -4_000],
        ["1010", -2_000],
      ]);
      expect(cf.netOperatingCents).toBe(24_000);

      // Net cash change = 24,000 - 25,000 + 100,000 = 99,000
      expect(cf.netCashChangeCents).toBe(99_000);
      expect(cf.endingCashCents).toBe(99_000);
      expect(cf.balanceSheetCashCents).toBe(99_000);
      expect(cf.reconcilesWithBalanceSheet).toBe(true);

      // Query parameter ?account=1010 returns petty cash flow
      const pettyRes = await app.request("/api/ledger/cash-flow?account=1010");
      expect(pettyRes.status).toBe(200);
      const pettyCf = (await pettyRes.json()) as CashFlowStatement;
      expect(pettyCf.cashAccountCode).toBe("1010");
      expect(pettyCf.operatingActivities).toHaveLength(1);
      expect(pettyCf.endingCashCents).toBe(2_000);
      expect(pettyCf.balanceSheetCashCents).toBe(2_000);
      expect(pettyCf.reconcilesWithBalanceSheet).toBe(true);

      // Embedded inside getFinancialStatements
      const statements = await getFinancialStatements(env.db);
      expect(statements.cashFlowStatement).toEqual(cf);

      // All kernel invariants including Cash Flow Reconciliation pass
      await assertKernelInvariants(env.db, [miniManifest]);
    } finally {
      await env.close();
    }
  });
});

describe("@tenon/kernel trial balance, account ledger, and long-term debt cash flow", () => {
  it("computes trial balance totals, normal-balance signs, reversal netting, and account ledger running balances", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await seedChartOfAccounts(env.db, [
        { code: "1200", name: "Accounts Receivable", type: "asset", normalBalance: "debit" },
        { code: "2000", name: "Accounts Payable", type: "liability", normalBalance: "credit" },
        { code: "3000", name: "Owner Equity", type: "equity", normalBalance: "credit" },
        { code: "4000", name: "Product Revenue", type: "revenue", normalBalance: "credit" },
      ]);

      const rec = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-801", amountCents: 1_000 } },
        employee,
      );

      const post = (
        transitionId: string,
        date: string,
        description: string,
        lines: { accountCode: string; side: "debit" | "credit"; amountCents: number }[],
      ) =>
        postJournalEntry(env.db, {
          moduleId: miniManifest.id,
          recordId: rec.record.id,
          transitionId,
          postingDate: new Date(date),
          description,
          actorId: controller.id,
          lines,
        });

      const funding = await post("fund", "2026-06-01T00:00:00.000Z", "Owner funding", [
        { accountCode: "1000", side: "debit", amountCents: 100_000 },
        { accountCode: "3000", side: "credit", amountCents: 100_000 },
      ]);
      await post("invoice", "2026-06-02T00:00:00.000Z", "Credit sale", [
        { accountCode: "1200", side: "debit", amountCents: 30_000 },
        { accountCode: "4000", side: "credit", amountCents: 30_000 },
      ]);
      const collection = await post("collect", "2026-06-03T00:00:00.000Z", "Collect AR", [
        { accountCode: "1000", side: "debit", amountCents: 20_000 },
        { accountCode: "1200", side: "credit", amountCents: 20_000 },
      ]);
      const erroneous = await post("expense", "2026-06-04T00:00:00.000Z", "Erroneous travel", [
        { accountCode: "6100", side: "debit", amountCents: 5_000 },
        { accountCode: "1000", side: "credit", amountCents: 5_000 },
      ]);
      const reversal = await reverseJournalEntry(env.db, {
        entryId: erroneous.entry.id,
        actor: controller,
        reason: "Posted in error",
        postingDate: new Date("2026-06-05T00:00:00.000Z"),
      });
      // Two cash entries on the same posting date: ordering must fall back to journalEntryId
      const sameDayA = await post("misc_a", "2026-06-06T00:00:00.000Z", "Same-day A", [
        { accountCode: "1000", side: "debit", amountCents: 700 },
        { accountCode: "4000", side: "credit", amountCents: 700 },
      ]);
      const sameDayB = await post("misc_b", "2026-06-06T00:00:00.000Z", "Same-day B", [
        { accountCode: "6100", side: "debit", amountCents: 300 },
        { accountCode: "1000", side: "credit", amountCents: 300 },
      ]);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(161_000);
      expect(tb.totalCreditCents).toBe(161_000);
      expect(Number.isNaN(Date.parse(tb.generatedAt))).toBe(false);

      // Only accounts with postings, sorted by code (2000 AP has no activity)
      expect(tb.lines.map((l) => l.accountCode)).toEqual(["1000", "1200", "3000", "4000", "6100"]);
      expect(tb.accounts.some((a) => a.code === "2000")).toBe(true);

      const byCode = new Map(tb.lines.map((l) => [l.accountCode, l]));
      expect(byCode.get("1000")).toEqual({
        accountCode: "1000",
        accountName: "Cash",
        accountType: "asset",
        debitCents: 125_700,
        creditCents: 5_300,
        balanceCents: 120_400,
        normalBalance: "debit",
        isContra: false,
      });
      expect(byCode.get("1200")).toMatchObject({ accountType: "asset", balanceCents: 10_000 });
      // Credit-normal accounts report positive balances for credit surpluses
      expect(byCode.get("3000")).toMatchObject({
        accountType: "equity",
        debitCents: 0,
        creditCents: 100_000,
        balanceCents: 100_000,
        normalBalance: "credit",
        isContra: false,
      });
      expect(byCode.get("4000")).toMatchObject({ accountType: "revenue", balanceCents: 30_700 });
      // Reversal nets the erroneous expense; only the same-day 300 remains
      expect(byCode.get("6100")).toMatchObject({
        accountType: "expense",
        debitCents: 5_300,
        creditCents: 5_000,
        balanceCents: 300,
      });

      const statements = await getFinancialStatements(env.db);
      expect(statements.trialBalance.lines).toEqual(tb.lines);

      const ledger = await getAccountLedger(env.db, "1000");
      expect(ledger).toMatchObject({
        accountCode: "1000",
        accountName: "Cash",
        accountType: "asset",
        endingBalanceCents: 120_400,
      });
      const [firstSameDay, secondSameDay] =
        sameDayA.entry.id < sameDayB.entry.id ? [sameDayA, sameDayB] : [sameDayB, sameDayA];
      expect(ledger.entries.map((e) => e.journalEntryId)).toEqual([
        funding.entry.id,
        collection.entry.id,
        erroneous.entry.id,
        reversal.reversingEntry.entry.id,
        firstSameDay.entry.id,
        secondSameDay.entry.id,
      ]);
      expect(ledger.entries[0]).toEqual({
        journalEntryId: funding.entry.id,
        postedAt: "2026-06-01T00:00:00.000Z",
        memo: "Owner funding",
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        debitCents: 100_000,
        creditCents: 0,
        runningBalanceCents: 100_000,
        reversedEntryId: null,
      });
      expect(ledger.entries.slice(0, 4).map((e) => e.runningBalanceCents)).toEqual([
        100_000, 120_000, 115_000, 120_000,
      ]);
      expect(ledger.entries[3]).toMatchObject({
        moduleId: "kernel:ledger",
        debitCents: 5_000,
        creditCents: 0,
        reversedEntryId: erroneous.entry.id,
      });
      expect(ledger.entries.at(-1)?.runningBalanceCents).toBe(120_400);

      // Credit-normal running balance (4000 Revenue)
      const revenueLedger = await getAccountLedger(env.db, "4000");
      expect(revenueLedger.entries.map((e) => e.runningBalanceCents)).toEqual([30_000, 30_700]);
      expect(revenueLedger.endingBalanceCents).toBe(byCode.get("4000")?.balanceCents);

      // Every trial balance line agrees with its account ledger ending balance
      for (const line of tb.lines) {
        const acctLedger = await getAccountLedger(env.db, line.accountCode);
        expect(acctLedger.endingBalanceCents).toBe(line.balanceCents);
      }

      // Known account with no postings returns an empty ledger
      const apLedger = await getAccountLedger(env.db, "2000");
      expect(apLedger.entries).toEqual([]);
      expect(apLedger.endingBalanceCents).toBe(0);

      await expect(getAccountLedger(env.db, "9999")).rejects.toBeInstanceOf(AccountNotFoundError);

      await assertKernelInvariants(env.db, [miniManifest]);
    } finally {
      await env.close();
    }
  });

  it("serves GET /api/ledger/trial-balance and /api/ledger/accounts/:accountCode/entries with 404 for unknown accounts", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      const rec = await createRecord(
        env.db,
        miniManifest,
        { data: { claimNumber: "EXP-802", amountCents: 2_500 } },
        employee,
      );
      await executeTransition(env.db, miniManifest, {
        recordId: rec.record.id,
        transitionId: "reimburse",
        actor: controller,
        postingDate: new Date("2026-06-10T00:00:00.000Z"),
      });

      const app = createKernelApp({
        db: env.db,
        manifests: [miniManifest],
        defaultActor: employee,
      });

      const tbRes = await app.request("/api/ledger/trial-balance");
      expect(tbRes.status).toBe(200);
      const tb = (await tbRes.json()) as TrialBalance;
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(2_500);
      expect(tb.lines).toEqual([
        {
          accountCode: "1000",
          accountName: "Cash",
          accountType: "asset",
          debitCents: 0,
          creditCents: 2_500,
          balanceCents: -2_500,
          normalBalance: "debit",
          isContra: false,
        },
        {
          accountCode: "6100",
          accountName: "Travel Expense",
          accountType: "expense",
          debitCents: 2_500,
          creditCents: 0,
          balanceCents: 2_500,
          normalBalance: "debit",
          isContra: false,
        },
      ]);

      const ledgerRes = await app.request("/api/ledger/accounts/6100/entries");
      expect(ledgerRes.status).toBe(200);
      const ledger = (await ledgerRes.json()) as AccountLedger;
      expect(ledger.accountCode).toBe("6100");
      expect(ledger.entries).toHaveLength(1);
      expect(ledger.entries[0]).toMatchObject({
        memo: "Reimburse EXP-802",
        moduleId: miniManifest.id,
        recordId: rec.record.id,
        debitCents: 2_500,
        creditCents: 0,
        runningBalanceCents: 2_500,
        reversedEntryId: null,
      });
      expect(ledger.endingBalanceCents).toBe(2_500);

      const missingRes = await app.request("/api/ledger/accounts/9999/entries");
      expect(missingRes.status).toBe(404);
      const missing = (await missingRes.json()) as {
        error: { code: string; message: string; details?: Record<string, unknown> };
      };
      expect(missing.error.code).toBe("ACCOUNT_NOT_FOUND");
      expect(missing.error.details).toEqual({ accountCode: "9999" });
    } finally {
      await env.close();
    }
  });

  it("classifies 24xx long-term debt counter-accounts as financing ahead of 15xx investing, keeping interest operating", async () => {
    const debtManifest = defineModule({
      ...miniManifest,
      id: "test-notes",
      name: "Test Notes",
      chartOfAccounts: [
        { code: "1000", name: "Cash", type: "asset", normalBalance: "debit" },
        { code: "1500", name: "Equipment", type: "asset", normalBalance: "debit" },
        { code: "2400", name: "Notes Payable", type: "liability", normalBalance: "credit" },
        { code: "6500", name: "Interest Expense", type: "expense", normalBalance: "debit" },
        { code: "6100", name: "Travel Expense", type: "expense", normalBalance: "debit" },
      ],
    });
    const env = await createSimEnvironment([debtManifest]);
    try {
      const rec = await createRecord(
        env.db,
        debtManifest,
        { data: { claimNumber: "NOTE-1", amountCents: 50_000 } },
        employee,
      );
      const post = (
        transitionId: string,
        date: string,
        lines: { accountCode: string; side: "debit" | "credit"; amountCents: number }[],
      ) =>
        postJournalEntry(env.db, {
          moduleId: debtManifest.id,
          recordId: rec.record.id,
          transitionId,
          postingDate: new Date(date),
          description: transitionId,
          actorId: controller.id,
          lines,
        });

      // Borrow: DR 1000 / CR 2400 (+50,000 financing)
      await post("borrow", "2026-07-01T00:00:00.000Z", [
        { accountCode: "1000", side: "debit", amountCents: 50_000 },
        { accountCode: "2400", side: "credit", amountCents: 50_000 },
      ]);
      // Interest payment: DR 6500 / CR 1000 (-500 operating)
      await post("pay_interest", "2026-07-02T00:00:00.000Z", [
        { accountCode: "6500", side: "debit", amountCents: 500 },
        { accountCode: "1000", side: "credit", amountCents: 500 },
      ]);
      // Principal repayment: DR 2400 / CR 1000 (-10,000 financing)
      await post("repay_principal", "2026-07-03T00:00:00.000Z", [
        { accountCode: "2400", side: "debit", amountCents: 10_000 },
        { accountCode: "1000", side: "credit", amountCents: 10_000 },
      ]);
      // Seller-financed equipment: DR 1500 60,000 / CR 2400 40,000 / CR 1000 20,000
      // 24xx takes precedence over 15xx -> financing (-20,000)
      await post("financed_equipment", "2026-07-04T00:00:00.000Z", [
        { accountCode: "1500", side: "debit", amountCents: 60_000 },
        { accountCode: "2400", side: "credit", amountCents: 40_000 },
        { accountCode: "1000", side: "credit", amountCents: 20_000 },
      ]);

      const cf = await getCashFlowStatement(env.db);
      expect(cf.financingActivities.map((i) => [i.counterAccountCode, i.amountCents])).toEqual([
        ["2400", 50_000],
        ["2400", -10_000],
        ["2400", -20_000],
      ]);
      expect(cf.financingActivities[0]?.counterAccountName).toBe("Notes Payable");
      expect(cf.netFinancingCents).toBe(20_000);
      expect(cf.investingActivities).toEqual([]);
      expect(cf.operatingActivities.map((i) => [i.counterAccountCode, i.amountCents])).toEqual([
        ["6500", -500],
      ]);
      expect(cf.netOperatingCents).toBe(-500);
      expect(cf.endingCashCents).toBe(19_500);
      expect(cf.reconcilesWithBalanceSheet).toBe(true);

      const tb = await getTrialBalance(env.db);
      expect(tb.lines.find((l) => l.accountCode === "2400")).toMatchObject({
        accountType: "liability",
        debitCents: 10_000,
        creditCents: 90_000,
        balanceCents: 80_000,
      });

      await assertKernelInvariants(env.db, [debtManifest]);
    } finally {
      await env.close();
    }
  });
});

describe("@tenon/kernel period-scoped and comparative financial statements", () => {
  const periodManifest = defineModule({
    ...miniManifest,
    id: "period-reports",
    name: "Period Reports",
    chartOfAccounts: [
      { code: "1000", name: "Cash", type: "asset", normalBalance: "debit" },
      { code: "1200", name: "Accounts Receivable", type: "asset", normalBalance: "debit" },
      { code: "1500", name: "Equipment", type: "asset", normalBalance: "debit" },
      { code: "3000", name: "Owner Capital", type: "equity", normalBalance: "credit" },
      { code: "4000", name: "Services Revenue", type: "revenue", normalBalance: "credit" },
      { code: "6100", name: "Travel Expense", type: "expense", normalBalance: "debit" },
    ],
  });

  type Line = { accountCode: string; side: "debit" | "credit"; amountCents: number };

  async function setupTwoPeriods() {
    const env = await createSimEnvironment([periodManifest]);
    await createFiscalPeriod(env.db, {
      id: "p_2026_11",
      name: "November 2026",
      startDate: new Date("2026-11-01T00:00:00.000Z"),
      endDate: new Date("2026-11-30T23:59:59.999Z"),
    });
    await createFiscalPeriod(env.db, {
      id: "p_2026_12",
      name: "December 2026",
      startDate: new Date("2026-12-01T00:00:00.000Z"),
      endDate: new Date("2026-12-31T23:59:59.999Z"),
    });
    const rec = await createRecord(
      env.db,
      periodManifest,
      { data: { claimNumber: "PER-1", amountCents: 1 } },
      employee,
    );
    const post = (transitionId: string, date: string, lines: Line[]) =>
      postJournalEntry(env.db, {
        moduleId: periodManifest.id,
        recordId: rec.record.id,
        transitionId,
        postingDate: new Date(date),
        description: transitionId,
        actorId: controller.id,
        lines,
      });
    const postOctoberAndNovember = async () => {
      // Prior activity (before November): owner capital
      await post("capital", "2026-10-15T00:00:00.000Z", [
        { accountCode: "1000", side: "debit", amountCents: 100_000 },
        { accountCode: "3000", side: "credit", amountCents: 100_000 },
      ]);
      await post("nov_cash_sale", "2026-11-05T00:00:00.000Z", [
        { accountCode: "1000", side: "debit", amountCents: 30_000 },
        { accountCode: "4000", side: "credit", amountCents: 30_000 },
      ]);
      await post("nov_travel", "2026-11-10T00:00:00.000Z", [
        { accountCode: "6100", side: "debit", amountCents: 8_000 },
        { accountCode: "1000", side: "credit", amountCents: 8_000 },
      ]);
      await post("nov_credit_sale", "2026-11-20T15:00:00.000Z", [
        { accountCode: "1200", side: "debit", amountCents: 5_000 },
        { accountCode: "4000", side: "credit", amountCents: 5_000 },
      ]);
    };
    const postDecember = async () => {
      await post("dec_cash_sale", "2026-12-03T00:00:00.000Z", [
        { accountCode: "1000", side: "debit", amountCents: 12_000 },
        { accountCode: "4000", side: "credit", amountCents: 12_000 },
      ]);
      await post("dec_travel", "2026-12-08T00:00:00.000Z", [
        { accountCode: "6100", side: "debit", amountCents: 4_500 },
        { accountCode: "1000", side: "credit", amountCents: 4_500 },
      ]);
      await post("dec_equipment", "2026-12-15T00:00:00.000Z", [
        { accountCode: "1500", side: "debit", amountCents: 20_000 },
        { accountCode: "1000", side: "credit", amountCents: 20_000 },
      ]);
    };
    return { env, postOctoberAndNovember, postDecember };
  }

  const equityBalance = (stmt: FinancialStatements, code: string) =>
    stmt.balanceSheet.equityAccounts.find((a) => a.code === code)?.balanceCents ?? 0;

  it("isolates per-period P&L, keeps the balance sheet cumulative, and reconciles beginning/ending cash", async () => {
    const { env, postOctoberAndNovember, postDecember } = await setupTwoPeriods();
    try {
      await postOctoberAndNovember();
      await postDecember();

      const nov = await getFinancialStatements(env.db, { periodId: "p_2026_11" });
      expect(nov.period).toEqual({
        periodId: "p_2026_11",
        label: "November 2026",
        from: "2026-11-01T00:00:00.000Z",
        to: "2026-11-30T23:59:59.999Z",
      });
      expect(nov.asOf).toBe("2026-11-30T23:59:59.999Z");
      expect(nov.incomeStatement.totalRevenueCents).toBe(35_000);
      expect(nov.incomeStatement.totalExpenseCents).toBe(8_000);
      expect(nov.incomeStatement.netIncomeCents).toBe(27_000);
      // Balance sheet cumulative as of Nov 30 (includes October capital, excludes December)
      expect(nov.balanceSheet.totalAssetsCents).toBe(127_000);
      expect(nov.balanceSheet.totalEquityCents).toBe(100_000);
      expect(nov.balanceSheet.retainedEarningsCents).toBe(27_000);
      expect(nov.balanceSheet.equationHolds).toBe(true);
      expect(nov.trialBalance.isBalanced).toBe(true);
      expect(nov.trialBalance.lines.find((l) => l.accountCode === "1500")).toBeUndefined();
      // Cash flow: beginning (before Nov 1) + net change = ending = BS cash as of Nov 30
      expect(nov.cashFlowStatement.beginningCashCents).toBe(100_000);
      expect(nov.cashFlowStatement.netCashChangeCents).toBe(22_000);
      expect(nov.cashFlowStatement.endingCashCents).toBe(122_000);
      expect(nov.cashFlowStatement.balanceSheetCashCents).toBe(122_000);
      expect(nov.cashFlowStatement.reconcilesWithBalanceSheet).toBe(true);
      expect(nov.cashFlowStatement.financingActivities).toEqual([]);

      const dec = await getFinancialStatements(env.db, { periodId: "p_2026_12" });
      expect(dec.period.label).toBe("December 2026");
      expect(dec.incomeStatement.totalRevenueCents).toBe(12_000);
      expect(dec.incomeStatement.totalExpenseCents).toBe(4_500);
      expect(dec.incomeStatement.netIncomeCents).toBe(7_500);
      expect(dec.balanceSheet.totalAssetsCents).toBe(134_500);
      expect(dec.balanceSheet.retainedEarningsCents).toBe(34_500);
      expect(dec.balanceSheet.equationHolds).toBe(true);
      expect(dec.cashFlowStatement.beginningCashCents).toBe(122_000);
      expect(dec.cashFlowStatement.netOperatingCents).toBe(7_500);
      expect(dec.cashFlowStatement.netInvestingCents).toBe(-20_000);
      expect(dec.cashFlowStatement.endingCashCents).toBe(109_500);
      expect(dec.cashFlowStatement.reconcilesWithBalanceSheet).toBe(true);

      // Explicit date-only range: `to` is inclusive through the end of that UTC day
      const range = await getFinancialStatements(env.db, { from: "2026-11-01", to: "2026-11-20" });
      expect(range.period).toEqual({
        periodId: null,
        label: "2026-11-01 – 2026-11-20",
        from: "2026-11-01T00:00:00.000Z",
        to: "2026-11-20T23:59:59.999Z",
      });
      expect(range.incomeStatement.totalRevenueCents).toBe(35_000);
      const rangeBefore3pm = await getFinancialStatements(env.db, {
        from: "2026-11-01T00:00:00.000Z",
        to: "2026-11-20T14:59:59.000Z",
      });
      expect(rangeBefore3pm.incomeStatement.totalRevenueCents).toBe(30_000);
      expect(rangeBefore3pm.balanceSheet.equationHolds).toBe(true);

      // Standalone cash flow and trial balance accept the same options
      const cfDec = await getCashFlowStatement(env.db, { periodId: "p_2026_12" });
      expect(cfDec.beginningCashCents).toBe(122_000);
      expect(cfDec.endingCashCents).toBe(109_500);
      expect(cfDec.reconcilesWithBalanceSheet).toBe(true);
      const cfRange = await getCashFlowStatement(env.db, "1000", {
        from: "2026-12-01",
        to: "2026-12-31",
      });
      expect(cfRange).toEqual(cfDec);
      const tbNov = await getTrialBalance(env.db, { to: "2026-11-30" });
      expect(tbNov.isBalanced).toBe(true);
      expect(tbNov.totalDebitCents).toBe(143_000);
      expect(tbNov.lines.find((l) => l.accountCode === "1000")?.balanceCents).toBe(122_000);

      // Default (no options) = all time, unchanged
      const all = await getFinancialStatements(env.db);
      expect(all.period).toEqual({ periodId: null, label: "All time", from: null, to: null });
      expect(all.incomeStatement.netIncomeCents).toBe(34_500);
      expect(all.balanceSheet.retainedEarningsCents).toBe(34_500);
      expect(all.balanceSheet.totalAssetsCents).toBe(134_500);
      expect(all.balanceSheet.equationHolds).toBe(true);
      expect(all.cashFlowStatement.beginningCashCents).toBe(0);
      expect(all.cashFlowStatement.endingCashCents).toBe(109_500);
      expect(all.cashFlowStatement.reconcilesWithBalanceSheet).toBe(true);
      const defaultCf = await getCashFlowStatement(env.db);
      expect(defaultCf.beginningCashCents).toBe(0);
      expect(defaultCf.endingCashCents).toBe(109_500);
      expect((await getTrialBalance(env.db)).totalDebitCents).toBe(
        all.trialBalance.totalDebitCents,
      );

      // Comparative statements share one snapshot and preserve request order
      const comparison = await getComparativeFinancialStatements(env.db, [
        { periodId: "p_2026_12" },
        { periodId: "p_2026_11" },
      ]);
      expect(comparison.periods.map((p) => p.period.periodId)).toEqual(["p_2026_12", "p_2026_11"]);
      expect(comparison.periods.map((p) => p.incomeStatement.netIncomeCents)).toEqual([
        7_500, 27_000,
      ]);

      // Validation and not-found errors
      await expect(
        getFinancialStatements(env.db, { periodId: "p_missing" }),
      ).rejects.toBeInstanceOf(RecordNotFoundError);
      await expect(
        getFinancialStatements(env.db, { from: "2026-12-31", to: "2026-11-01" }),
      ).rejects.toBeInstanceOf(ValidationError);
      await expect(getFinancialStatements(env.db, { from: "not-a-date" })).rejects.toBeInstanceOf(
        ValidationError,
      );
      await expect(getFinancialStatements(env.db, { to: "2026-02-31" })).rejects.toBeInstanceOf(
        ValidationError,
      );
      await expect(
        getFinancialStatements(env.db, { periodId: "p_2026_11", from: "2026-11-01" }),
      ).rejects.toBeInstanceOf(ValidationError);
      await expect(getComparativeFinancialStatements(env.db, [])).rejects.toBeInstanceOf(
        ValidationError,
      );
      await expect(
        getComparativeFinancialStatements(
          env.db,
          Array.from({ length: 13 }, () => ({ periodId: "p_2026_11" })),
        ),
      ).rejects.toBeInstanceOf(ValidationError);
      await expect(
        getComparativeFinancialStatements(env.db, [
          { periodId: "p_2026_11" },
          { periodId: "nope" },
        ]),
      ).rejects.toBeInstanceOf(RecordNotFoundError);

      await assertKernelInvariants(env.db, [periodManifest]);
    } finally {
      await env.close();
    }
  });

  it("keeps closed-period P&L intact and the balance sheet equation holding after closeFiscalPeriod", async () => {
    const { env, postOctoberAndNovember, postDecember } = await setupTwoPeriods();
    try {
      await postOctoberAndNovember();
      const closed = await closeFiscalPeriod(env.db, {
        periodId: "p_2026_11",
        actor: controller,
        reason: "November close",
      });
      expect(closed.closingEntry?.entry.postingDate.toISOString()).toBe("2026-11-30T23:59:59.999Z");
      await postDecember();

      // November P&L still reports its operating results (closing entry excluded)
      const nov = await getFinancialStatements(env.db, { periodId: "p_2026_11" });
      expect(nov.incomeStatement.totalRevenueCents).toBe(35_000);
      expect(nov.incomeStatement.totalExpenseCents).toBe(8_000);
      expect(nov.incomeStatement.netIncomeCents).toBe(27_000);
      // ...while the Balance Sheet as of Nov 30 reflects the close into 3100
      expect(equityBalance(nov, "3100")).toBe(27_000);
      expect(nov.balanceSheet.totalEquityCents).toBe(127_000);
      expect(nov.balanceSheet.retainedEarningsCents).toBe(0);
      expect(nov.balanceSheet.totalAssetsCents).toBe(127_000);
      expect(nov.balanceSheet.equationHolds).toBe(true);
      expect(nov.cashFlowStatement.reconcilesWithBalanceSheet).toBe(true);

      const dec = await getFinancialStatements(env.db, { periodId: "p_2026_12" });
      expect(dec.incomeStatement.netIncomeCents).toBe(7_500);
      expect(equityBalance(dec, "3100")).toBe(27_000);
      expect(dec.balanceSheet.retainedEarningsCents).toBe(7_500);
      expect(dec.balanceSheet.totalAssetsCents).toBe(134_500);
      expect(dec.balanceSheet.totalLiabilitiesAndEquityCents).toBe(134_500);
      expect(dec.balanceSheet.equationHolds).toBe(true);
      expect(dec.cashFlowStatement.beginningCashCents).toBe(122_000);
      expect(dec.cashFlowStatement.reconcilesWithBalanceSheet).toBe(true);

      // All-time default keeps the prior semantics (closing entries included in the P&L)
      const all = await getFinancialStatements(env.db);
      expect(all.incomeStatement.netIncomeCents).toBe(7_500);
      expect(all.balanceSheet.retainedEarningsCents).toBe(7_500);
      expect(equityBalance(all, "3100")).toBe(27_000);
      expect(all.balanceSheet.equationHolds).toBe(true);

      await assertKernelInvariants(env.db, [periodManifest]);
    } finally {
      await env.close();
    }
  });

  it("closes only activity through the period end when later-dated activity exists", async () => {
    const { env, postOctoberAndNovember, postDecember } = await setupTwoPeriods();
    try {
      await postOctoberAndNovember();
      await postDecember();
      await closeFiscalPeriod(env.db, { periodId: "p_2026_11", actor: controller });

      const comparison = await getComparativeFinancialStatements(env.db, [
        { periodId: "p_2026_11" },
        { periodId: "p_2026_12" },
      ]);
      const [nov, dec] = comparison.periods;
      expect(nov?.incomeStatement.netIncomeCents).toBe(27_000);
      expect(dec?.incomeStatement.netIncomeCents).toBe(7_500);
      for (const stmt of comparison.periods) {
        expect(stmt.balanceSheet.equationHolds).toBe(true);
        expect(stmt.trialBalance.isBalanced).toBe(true);
        expect(stmt.cashFlowStatement.reconcilesWithBalanceSheet).toBe(true);
      }
      expect(dec?.balanceSheet.totalAssetsCents).toBe(134_500);

      // Nov 30 temporary accounts are zeroed; December's P&L is untouched by the November close.
      const novTb = await getTrialBalance(env.db, { to: "2026-11-30" });
      for (const line of novTb.lines) {
        if (line.accountType === "revenue" || line.accountType === "expense") {
          expect(line.balanceCents).toBe(0);
        }
      }
      const allTime = await getFinancialStatements(env.db);
      expect(allTime.incomeStatement.netIncomeCents).toBe(7_500);
    } finally {
      await env.close();
    }
  });

  it("serves period-scoped and comparative statements over HTTP with 400/404 errors", async () => {
    const { env, postOctoberAndNovember, postDecember } = await setupTwoPeriods();
    try {
      await postOctoberAndNovember();
      await postDecember();
      const app = createKernelApp({ db: env.db, manifests: [periodManifest] });
      type ErrorBody = { error: { code: string; message: string } };

      const novRes = await app.request("/api/ledger/statements?periodId=p_2026_11");
      expect(novRes.status).toBe(200);
      const nov = (await novRes.json()) as FinancialStatements;
      expect(nov.period.periodId).toBe("p_2026_11");
      expect(nov.incomeStatement.netIncomeCents).toBe(27_000);
      expect(nov.balanceSheet.equationHolds).toBe(true);

      const rangeRes = await app.request("/api/ledger/statements?from=2026-12-01&to=2026-12-31");
      expect(rangeRes.status).toBe(200);
      const range = (await rangeRes.json()) as FinancialStatements;
      expect(range.period.label).toBe("2026-12-01 – 2026-12-31");
      expect(range.incomeStatement.netIncomeCents).toBe(7_500);

      const allRes = await app.request("/api/ledger/statements");
      const all = (await allRes.json()) as FinancialStatements;
      expect(all.period).toEqual({ periodId: null, label: "All time", from: null, to: null });
      expect(all.incomeStatement.netIncomeCents).toBe(34_500);

      const cfRes = await app.request("/api/ledger/cash-flow?periodId=p_2026_12");
      expect(cfRes.status).toBe(200);
      const cf = (await cfRes.json()) as CashFlowStatement;
      expect(cf.beginningCashCents).toBe(122_000);
      expect(cf.endingCashCents).toBe(109_500);
      expect(cf.reconcilesWithBalanceSheet).toBe(true);

      const tbRes = await app.request("/api/ledger/trial-balance?to=2026-11-30");
      expect(tbRes.status).toBe(200);
      const tb = (await tbRes.json()) as TrialBalance;
      expect(tb.totalDebitCents).toBe(143_000);
      expect(tb.isBalanced).toBe(true);

      const compareRes = await app.request(
        "/api/ledger/statements/compare?periodIds=p_2026_11,p_2026_12",
      );
      expect(compareRes.status).toBe(200);
      const compare = (await compareRes.json()) as { periods: FinancialStatements[] };
      expect(compare.periods.map((p) => p.period.label)).toEqual([
        "November 2026",
        "December 2026",
      ]);
      expect(compare.periods.map((p) => p.incomeStatement.netIncomeCents)).toEqual([27_000, 7_500]);

      const expectError = async (path: string, status: number, code: string) => {
        const res = await app.request(path);
        expect(res.status, path).toBe(status);
        expect(((await res.json()) as ErrorBody).error.code, path).toBe(code);
      };
      await expectError("/api/ledger/statements?periodId=p_missing", 404, "RECORD_NOT_FOUND");
      await expectError("/api/ledger/cash-flow?periodId=p_missing", 404, "RECORD_NOT_FOUND");
      await expectError("/api/ledger/trial-balance?periodId=p_missing", 404, "RECORD_NOT_FOUND");
      await expectError(
        "/api/ledger/statements?from=2026-12-31&to=2026-11-01",
        400,
        "VALIDATION_ERROR",
      );
      await expectError("/api/ledger/cash-flow?from=yesterday", 400, "VALIDATION_ERROR");
      await expectError("/api/ledger/statements/compare", 400, "VALIDATION_ERROR");
      await expectError("/api/ledger/statements/compare?periodIds=,", 400, "VALIDATION_ERROR");
      await expectError(
        `/api/ledger/statements/compare?periodIds=${Array.from({ length: 13 }, () => "p_2026_11").join(",")}`,
        400,
        "VALIDATION_ERROR",
      );
      await expectError(
        "/api/ledger/statements/compare?periodIds=p_2026_11,p_missing",
        404,
        "RECORD_NOT_FOUND",
      );
    } finally {
      await env.close();
    }
  });
});
