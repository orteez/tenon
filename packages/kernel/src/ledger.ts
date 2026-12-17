import crypto from "node:crypto";
import type { AccountDefinition } from "@tenon/manifest-sdk";
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { KernelDatabase, KernelExecutor } from "./db.js";
import {
  AccountNotFoundError,
  PeriodLockedError,
  UnbalancedLedgerError,
  ValidationError,
} from "./errors.js";
import type { Actor } from "./rbac.js";
import {
  type FiscalPeriodRow,
  type JournalEntryRow,
  type JournalLineRow,
  accounts,
  auditLogs,
  fiscalPeriods,
  journalEntries,
  journalLines,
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
  lines: JournalLineInput[];
}

export interface PostedJournalEntry {
  entry: JournalEntryRow;
  lines: JournalLineRow[];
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
