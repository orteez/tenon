import crypto from "node:crypto";
import type { AccountDefinition } from "@tenon/manifest-sdk";
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { KernelDatabase, KernelExecutor } from "./db.js";
import {
  AccountNotFoundError,
  InvalidStateTransitionError,
  PeriodLockedError,
  RecordNotFoundError,
  UnbalancedLedgerError,
  ValidationError,
} from "./errors.js";
import { type Actor, assertActorHasRole } from "./rbac.js";
import {
  type AuditLogRow,
  type FiscalPeriodRow,
  type JournalEntryRow,
  type JournalLineRow,
  type OutboxEventRow,
  accounts,
  auditLogs,
  fiscalPeriods,
  journalEntries,
  journalLines,
  outboxEvents,
} from "./schema.js";

export interface JournalLineInput {
  accountCode: string;
  side: "debit" | "credit";
  amountCents: number;
  memo?: string;
}

export interface PostJournalEntryInput {
  moduleId: string;
  recordId: string;
  transitionId: string;
  postingDate: Date;
  description: string;
  actorId: string;
  idempotencyKey?: string;
  reversedEntryId?: string;
  lines: JournalLineInput[];
}

export interface PostedJournalEntry {
  entry: JournalEntryRow;
  lines: JournalLineRow[];
}

export interface ReverseJournalEntryInput {
  entryId: string;
  actor: Actor;
  reason: string;
  postingDate?: Date;
}

export interface ReverseJournalEntryResult {
  originalEntryId: string;
  reversingEntry: PostedJournalEntry;
  auditLog: AuditLogRow;
  outboxEvent: OutboxEventRow;
}

export interface CloseFiscalPeriodInput {
  periodId: string;
  actor: Actor;
  reason?: string;
}

export interface CloseFiscalPeriodResult {
  period: FiscalPeriodRow;
  closingEntry: PostedJournalEntry | null;
  auditLog: AuditLogRow;
  outboxEvent: OutboxEventRow;
}

export interface TrialBalanceAccount {
  code: string;
  name: string;
  type: string;
  normalBalance: string;
  debitCents: number;
  creditCents: number;
  netBalanceCents: number;
}

export interface TrialBalance {
  accounts: TrialBalanceAccount[];
  totalDebitCents: number;
  totalCreditCents: number;
  isBalanced: boolean;
}

export async function seedChartOfAccounts(
  db: KernelExecutor,
  accountDefs: readonly AccountDefinition[],
): Promise<void> {
  for (const acct of accountDefs) {
    await db
      .insert(accounts)
      .values({
        code: acct.code,
        name: acct.name,
        type: acct.type,
        normalBalance: acct.normalBalance,
        isActive: true,
      })
      .onConflictDoNothing({ target: accounts.code });
  }
}

export async function createFiscalPeriod(
  db: KernelExecutor,
  input: {
    id: string;
    name: string;
    startDate: Date;
    endDate: Date;
    status?: "open" | "locked" | "closed";
  },
): Promise<FiscalPeriodRow> {
  if (input.endDate.getTime() < input.startDate.getTime()) {
    throw new ValidationError("Fiscal period endDate must be >= startDate");
  }
  const status = input.status ?? "open";
  const rows = await db
    .insert(fiscalPeriods)
    .values({
      id: input.id,
      name: input.name,
      startDate: input.startDate,
      endDate: input.endDate,
      status,
      lockedAt: status === "open" ? null : new Date(),
    })
    .onConflictDoNothing({ target: fiscalPeriods.id })
    .returning();

  const created = rows[0];
  if (created) return created;

  const existing = await db
    .select()
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.id, input.id))
    .limit(1);
  const found = existing[0];
  if (!found) {
    throw new ValidationError(`Unable to create or load fiscal period "${input.id}"`);
  }
  return found;
}

export async function setFiscalPeriodStatus(
  db: KernelDatabase,
  periodId: string,
  status: "open" | "locked" | "closed",
  actor: Actor,
  reason?: string,
): Promise<FiscalPeriodRow> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(fiscalPeriods)
      .where(eq(fiscalPeriods.id, periodId))
      .limit(1);
    const current = existing[0];
    if (!current) {
      throw new ValidationError(`Fiscal period "${periodId}" not found`);
    }
    if (current.status === "closed" && status !== "closed") {
      throw new PeriodLockedError(
        `Closed fiscal period cannot be reopened (period "${periodId}")`,
        {
          periodId,
          currentStatus: current.status,
          requestedStatus: status,
        },
      );
    }

    const now = new Date();
    const updatedRows = await tx
      .update(fiscalPeriods)
      .set({
        status,
        lockedBy: status === "open" ? null : actor.id,
        lockedAt: status === "open" ? null : now,
      })
      .where(eq(fiscalPeriods.id, periodId))
      .returning();

    const updated = updatedRows[0];
    if (!updated) {
      throw new ValidationError(`Failed to update fiscal period "${periodId}"`);
    }

    await tx.insert(auditLogs).values({
      id: `aud_${crypto.randomUUID()}`,
      moduleId: "kernel:fiscal_periods",
      recordId: periodId,
      action: "period_lock",
      fromState: current.status,
      toState: status,
      actorId: actor.id,
      actorRoles: actor.roles,
      reason: reason ?? null,
      diff: { status: { before: current.status, after: status } },
      createdAt: now,
    });

    return updated;
  });
}

export async function listFiscalPeriods(db: KernelExecutor): Promise<FiscalPeriodRow[]> {
  return db.select().from(fiscalPeriods).orderBy(desc(fiscalPeriods.startDate));
}

export async function resolveOpenPeriodForDate(
  tx: KernelExecutor,
  postingDate: Date,
): Promise<FiscalPeriodRow | null> {
  const overlapping = await tx
    .select()
    .from(fiscalPeriods)
    .where(and(lte(fiscalPeriods.startDate, postingDate), gte(fiscalPeriods.endDate, postingDate)));

  const locked = overlapping.find((p) => p.status === "locked" || p.status === "closed");
  if (locked) {
    throw new PeriodLockedError(
      `Posting date ${postingDate.toISOString()} falls in ${locked.status} fiscal period "${locked.name}" (${locked.id})`,
      {
        periodId: locked.id,
        periodName: locked.name,
        periodStatus: locked.status,
        postingDate: postingDate.toISOString(),
      },
    );
  }

  return overlapping[0] ?? null;
}

/**
 * Atomically validates and posts a balanced double-entry journal entry.
 * Enforces:
 *  - >= 2 lines
 *  - Strictly positive safe integer cents on every line
 *  - Active accounts in Chart of Accounts
 *  - SUM(debits) === SUM(credits)
 *  - Fiscal period is open for postingDate
 */
export async function postJournalEntry(
  tx: KernelExecutor,
  input: PostJournalEntryInput,
): Promise<PostedJournalEntry> {
  if (input.lines.length < 2) {
    throw new UnbalancedLedgerError(
      "A journal entry must contain at least two lines (debit and credit)",
      { lineCount: input.lines.length },
    );
  }

  let debitTotal = 0;
  let creditTotal = 0;
  const referencedAccounts = new Set<string>();

  for (const line of input.lines) {
    if (!Number.isSafeInteger(line.amountCents) || line.amountCents <= 0) {
      throw new UnbalancedLedgerError(
        `Journal line amount must be a positive safe integer in cents (got ${line.amountCents})`,
        { accountCode: line.accountCode, amountCents: line.amountCents },
      );
    }
    if (line.side === "debit") {
      debitTotal += line.amountCents;
    } else if (line.side === "credit") {
      creditTotal += line.amountCents;
    } else {
      throw new ValidationError(`Invalid journal line side "${String(line.side)}"`);
    }
    referencedAccounts.add(line.accountCode);
  }

  if (debitTotal !== creditTotal || debitTotal <= 0) {
    throw new UnbalancedLedgerError(
      `Double-entry invariant violated: debits (${debitTotal}) !== credits (${creditTotal})`,
      { debitTotal, creditTotal },
    );
  }

  // Enforce fiscal period lock before writing to the General Ledger
  const period = await resolveOpenPeriodForDate(tx, input.postingDate);

  // Verify every account exists and is active
  const accountCodes = [...referencedAccounts];
  const foundAccounts = await tx
    .select()
    .from(accounts)
    .where(inArray(accounts.code, accountCodes));

  const activeAccountMap = new Map(foundAccounts.map((a) => [a.code, a]));
  for (const code of accountCodes) {
    const acct = activeAccountMap.get(code);
    if (!acct) {
      throw new AccountNotFoundError(`Account "${code}" does not exist in Chart of Accounts`, {
        accountCode: code,
      });
    }
    if (!acct.isActive) {
      throw new ValidationError(`Account "${code}" is inactive and cannot be posted to`, {
        accountCode: code,
      });
    }
  }

  // Idempotency support
  if (input.idempotencyKey) {
    const existingEntries = await tx
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.idempotencyKey, input.idempotencyKey))
      .limit(1);
    const existingEntry = existingEntries[0];
    if (existingEntry) {
      const existingLines = await tx
        .select()
        .from(journalLines)
        .where(eq(journalLines.journalEntryId, existingEntry.id));
      return { entry: existingEntry, lines: existingLines };
    }
  }

  const entryId = `je_${crypto.randomUUID()}`;
  const insertedEntries = await tx
    .insert(journalEntries)
    .values({
      id: entryId,
      moduleId: input.moduleId,
      recordId: input.recordId,
      transitionId: input.transitionId,
      postingDate: input.postingDate,
      periodId: period?.id ?? null,
      description: input.description,
      actorId: input.actorId,
      idempotencyKey: input.idempotencyKey ?? null,
      reversedEntryId: input.reversedEntryId ?? null,
    })
    .returning();

  const entry = insertedEntries[0];
  if (!entry) {
    throw new ValidationError("Failed to insert journal entry");
  }

  const insertedLines = await tx
    .insert(journalLines)
    .values(
      input.lines.map((line) => ({
        id: `jl_${crypto.randomUUID()}`,
        journalEntryId: entryId,
        accountCode: line.accountCode,
        side: line.side,
        amountCents: line.amountCents,
        memo: line.memo ?? null,
      })),
    )
    .returning();

  return { entry, lines: insertedLines };
}

export async function listJournalEntries(
  db: KernelExecutor,
  filter?: { moduleId?: string; recordId?: string },
): Promise<PostedJournalEntry[]> {
  const entries =
    filter?.moduleId && filter?.recordId
      ? await db
          .select()
          .from(journalEntries)
          .where(
            and(
              eq(journalEntries.moduleId, filter.moduleId),
              eq(journalEntries.recordId, filter.recordId),
            ),
          )
          .orderBy(desc(journalEntries.createdAt))
      : await db.select().from(journalEntries).orderBy(desc(journalEntries.createdAt));

  if (entries.length === 0) return [];

  const entryIds = entries.map((e) => e.id);
  const allLines = await db
    .select()
    .from(journalLines)
    .where(inArray(journalLines.journalEntryId, entryIds));

  const linesByEntry = new Map<string, JournalLineRow[]>();
  for (const line of allLines) {
    const list = linesByEntry.get(line.journalEntryId) ?? [];
    list.push(line);
    linesByEntry.set(line.journalEntryId, list);
  }

  return entries.map((entry) => ({
    entry,
    lines: linesByEntry.get(entry.id) ?? [],
  }));
}

export async function getTrialBalance(db: KernelExecutor): Promise<TrialBalance> {
  const allAccounts = await db.select().from(accounts);
  const allLines = await db.select().from(journalLines);

  const totalsByCode = new Map<string, { debitCents: number; creditCents: number }>();
  for (const acct of allAccounts) {
    totalsByCode.set(acct.code, { debitCents: 0, creditCents: 0 });
  }

  let totalDebitCents = 0;
  let totalCreditCents = 0;

  for (const line of allLines) {
    const current = totalsByCode.get(line.accountCode) ?? { debitCents: 0, creditCents: 0 };
    if (line.side === "debit") {
      current.debitCents += line.amountCents;
      totalDebitCents += line.amountCents;
    } else {
      current.creditCents += line.amountCents;
      totalCreditCents += line.amountCents;
    }
    totalsByCode.set(line.accountCode, current);
  }

  const trialAccounts: TrialBalanceAccount[] = allAccounts
    .map((acct) => {
      const totals = totalsByCode.get(acct.code) ?? { debitCents: 0, creditCents: 0 };
      const netBalanceCents =
        acct.normalBalance === "debit"
          ? totals.debitCents - totals.creditCents
          : totals.creditCents - totals.debitCents;
      return {
        code: acct.code,
        name: acct.name,
        type: acct.type,
        normalBalance: acct.normalBalance,
        debitCents: totals.debitCents,
        creditCents: totals.creditCents,
        netBalanceCents,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  return {
    accounts: trialAccounts,
    totalDebitCents,
    totalCreditCents,
    isBalanced: totalDebitCents === totalCreditCents,
  };
}

const RETAINED_EARNINGS_ACCOUNT: AccountDefinition = {
  code: "3100",
  name: "Retained Earnings",
  type: "equity",
  normalBalance: "credit",
};

/**
 * Atomically posts an immutable reversing journal entry that mirrors every debit/credit line
 * of an existing posted journal entry, writes a "reversal" audit log, and enqueues an outbox event.
 */
export async function reverseJournalEntry(
  db: KernelDatabase,
  input: ReverseJournalEntryInput,
): Promise<ReverseJournalEntryResult> {
  assertActorHasRole(input.actor, ["finance_manager", "controller", "accountant"], {
    action: "kernel:ledger:reverse",
    moduleId: "kernel:ledger",
  });

  const trimmedReason = input.reason.trim();
  if (trimmedReason.length === 0) {
    throw new ValidationError("Reversing a journal entry requires a non-empty reason", {
      entryId: input.entryId,
    });
  }

  return db.transaction(async (tx) => {
    const originalRows = await tx
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.id, input.entryId))
      .limit(1);
    const original = originalRows[0];
    if (!original) {
      throw new RecordNotFoundError(`Journal entry "${input.entryId}" not found`, {
        entryId: input.entryId,
      });
    }

    const existingReversals = await tx
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.reversedEntryId, original.id))
      .limit(1);
    const alreadyReversed = existingReversals[0];
    if (alreadyReversed) {
      throw new InvalidStateTransitionError(
        `Journal entry has already been reversed (reversing entry "${alreadyReversed.id}")`,
        {
          entryId: original.id,
          reversingEntryId: alreadyReversed.id,
        },
      );
    }

    const originalLines = await tx
      .select()
      .from(journalLines)
      .where(eq(journalLines.journalEntryId, original.id));

    const mirroredLines: JournalLineInput[] = originalLines.map((line) => ({
      accountCode: line.accountCode,
      side: line.side === "debit" ? "credit" : "debit",
      amountCents: line.amountCents,
      memo: `Reversal: ${line.memo ?? original.description}`,
    }));

    const now = new Date();
    const postingDate = input.postingDate ?? now;

    const reversingEntry = await postJournalEntry(tx, {
      moduleId: "kernel:ledger",
      recordId: original.id,
      transitionId: "reverse",
      postingDate,
      description: `Reversal: ${original.description}`,
      actorId: input.actor.id,
      idempotencyKey: `rev_je_${original.id}`,
      reversedEntryId: original.id,
      lines: mirroredLines,
    });

    const auditInserted = await tx
      .insert(auditLogs)
      .values({
        id: `aud_${crypto.randomUUID()}`,
        moduleId: "kernel:ledger",
        recordId: original.id,
        action: "reversal",
        transitionId: "reverse",
        fromState: null,
        toState: null,
        actorId: input.actor.id,
        actorRoles: input.actor.roles,
        reason: trimmedReason,
        diff: {
          reversedEntryId: { before: null, after: original.id },
          reversingEntryId: { before: null, after: reversingEntry.entry.id },
        },
        journalEntryId: reversingEntry.entry.id,
        createdAt: now,
      })
      .returning();

    const auditLog = auditInserted[0];
    if (!auditLog) {
      throw new ValidationError("Failed to record reversal audit log");
    }

    const outboxInserted = await tx
      .insert(outboxEvents)
      .values({
        id: `out_${crypto.randomUUID()}`,
        topic: "tenon.ledger.reversed",
        moduleId: "kernel:ledger",
        recordId: original.id,
        transitionId: "reverse",
        auditLogId: auditLog.id,
        payload: {
          originalEntryId: original.id,
          reversingEntryId: reversingEntry.entry.id,
          originalModuleId: original.moduleId,
          originalRecordId: original.recordId,
          actorId: input.actor.id,
          reason: trimmedReason,
          postingDate: postingDate.toISOString(),
        },
        idempotencyKey: `rev_${original.id}`,
        status: "pending",
        attempts: 0,
        createdAt: now,
      })
      .returning();

    const outboxEvent = outboxInserted[0];
    if (!outboxEvent) {
      throw new ValidationError("Failed to record reversal outbox event");
    }

    return {
      originalEntryId: original.id,
      reversingEntry,
      auditLog,
      outboxEvent,
    };
  });
}

/**
 * Permanently closes a fiscal period by posting a balanced period-end closing entry
 * that zeroes all non-zero revenue and expense accounts into 3100 Retained Earnings,
 * sealing the period as "closed", and writing audit + outbox records atomically.
 */
export async function closeFiscalPeriod(
  db: KernelDatabase,
  input: CloseFiscalPeriodInput,
): Promise<CloseFiscalPeriodResult> {
  assertActorHasRole(input.actor, ["finance_manager", "controller"], {
    action: "kernel:fiscal_periods:close",
    moduleId: "kernel:fiscal_periods",
  });

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(fiscalPeriods)
      .where(eq(fiscalPeriods.id, input.periodId))
      .limit(1);
    const current = existingRows[0];
    if (!current) {
      throw new RecordNotFoundError(`Fiscal period "${input.periodId}" not found`, {
        periodId: input.periodId,
      });
    }
    if (current.status === "closed") {
      throw new PeriodLockedError(`Fiscal period "${input.periodId}" is already closed`, {
        periodId: input.periodId,
        periodStatus: current.status,
      });
    }

    const trialBalance = await getTrialBalance(tx);
    const closingLines: JournalLineInput[] = [];
    let totalClosingDebits = 0;
    let totalClosingCredits = 0;

    for (const acct of trialBalance.accounts) {
      if (acct.type !== "revenue" && acct.type !== "expense") {
        continue;
      }
      const netCredit = acct.creditCents - acct.debitCents;
      if (netCredit > 0) {
        closingLines.push({
          accountCode: acct.code,
          side: "debit",
          amountCents: netCredit,
          memo: `Period close (${current.name}): zero ${acct.name}`,
        });
        totalClosingDebits += netCredit;
      } else if (netCredit < 0) {
        const netDebit = -netCredit;
        closingLines.push({
          accountCode: acct.code,
          side: "credit",
          amountCents: netDebit,
          memo: `Period close (${current.name}): zero ${acct.name}`,
        });
        totalClosingCredits += netDebit;
      }
    }

    const netIncomeCents = totalClosingDebits - totalClosingCredits;
    const now = new Date();
    let closingEntry: PostedJournalEntry | null = null;

    if (closingLines.length > 0) {
      await seedChartOfAccounts(tx, [RETAINED_EARNINGS_ACCOUNT]);

      if (netIncomeCents > 0) {
        closingLines.push({
          accountCode: RETAINED_EARNINGS_ACCOUNT.code,
          side: "credit",
          amountCents: netIncomeCents,
          memo: `Period close (${current.name}): transfer Net Income to Retained Earnings`,
        });
      } else if (netIncomeCents < 0) {
        closingLines.push({
          accountCode: RETAINED_EARNINGS_ACCOUNT.code,
          side: "debit",
          amountCents: -netIncomeCents,
          memo: `Period close (${current.name}): transfer Net Loss to Retained Earnings`,
        });
      }

      if (current.status === "locked") {
        await tx
          .update(fiscalPeriods)
          .set({ status: "open" })
          .where(eq(fiscalPeriods.id, input.periodId));
      }

      closingEntry = await postJournalEntry(tx, {
        moduleId: "kernel:fiscal_periods",
        recordId: input.periodId,
        transitionId: "period_close",
        postingDate: current.endDate,
        description: `Period-end closing entry for ${current.name}`,
        actorId: input.actor.id,
        idempotencyKey: `close_je_${input.periodId}`,
        lines: closingLines,
      });
    }

    const updatedRows = await tx
      .update(fiscalPeriods)
      .set({
        status: "closed",
        lockedBy: input.actor.id,
        lockedAt: now,
      })
      .where(eq(fiscalPeriods.id, input.periodId))
      .returning();

    const period = updatedRows[0];
    if (!period) {
      throw new ValidationError(`Failed to close fiscal period "${input.periodId}"`);
    }

    const trimmedReason = input.reason?.trim() || null;

    const auditInserted = await tx
      .insert(auditLogs)
      .values({
        id: `aud_${crypto.randomUUID()}`,
        moduleId: "kernel:fiscal_periods",
        recordId: input.periodId,
        action: "period_close",
        transitionId: "period_close",
        fromState: current.status,
        toState: "closed",
        actorId: input.actor.id,
        actorRoles: input.actor.roles,
        reason: trimmedReason,
        diff: { status: { before: current.status, after: "closed" } },
        journalEntryId: closingEntry?.entry.id ?? null,
        createdAt: now,
      })
      .returning();

    const auditLog = auditInserted[0];
    if (!auditLog) {
      throw new ValidationError("Failed to record period close audit log");
    }

    const outboxInserted = await tx
      .insert(outboxEvents)
      .values({
        id: `out_${crypto.randomUUID()}`,
        topic: "tenon.period.closed",
        moduleId: "kernel:fiscal_periods",
        recordId: input.periodId,
        transitionId: "period_close",
        auditLogId: auditLog.id,
        payload: {
          periodId: input.periodId,
          periodName: current.name,
          fromStatus: current.status,
          toStatus: "closed",
          actorId: input.actor.id,
          reason: trimmedReason,
          closingEntryId: closingEntry?.entry.id ?? null,
          netIncomeCents,
        },
        idempotencyKey: `close_${input.periodId}`,
        status: "pending",
        attempts: 0,
        createdAt: now,
      })
      .returning();

    const outboxEvent = outboxInserted[0];
    if (!outboxEvent) {
      throw new ValidationError("Failed to record period close outbox event");
    }

    return {
      period,
      closingEntry,
      auditLog,
      outboxEvent,
    };
  });
}
