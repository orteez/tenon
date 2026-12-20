import {
  type AuditLogRow,
  type JournalEntryRow,
  type JournalLineRow,
  type KernelDatabase,
  type ModuleRecordRow,
  accounts,
  auditLogs,
  getCashFlowStatement,
  getFinancialStatements,
  journalEntries,
  journalLines,
  moduleRecords,
  outboxEvents,
} from "@tenon/kernel";
import {
  type ModuleManifest,
  computeDerivedFields,
  getInitialState,
  getStateDefinition,
  getTransitionDefinition,
} from "@tenon/manifest-sdk";
import { asc } from "drizzle-orm";

export class InvariantViolationError extends Error {
  constructor(message: string) {
    super(`KERNEL INVARIANT VIOLATION: ${message}`);
    this.name = "InvariantViolationError";
  }
}

function checkStraightLineSchedules(
  allRecords: readonly ModuleRecordRow[],
  allEntries: readonly JournalEntryRow[],
  allLines: readonly JournalLineRow[],
  logsByRecord: ReadonlyMap<string, readonly AuditLogRow[]>,
  manifestMap: ReadonlyMap<string, ModuleManifest>,
): void {
  const reversedIds = new Set<string>();
  for (const entry of allEntries) {
    if (entry.reversedEntryId !== null) reversedIds.add(entry.reversedEntryId);
  }
  let entriesByKey: Map<string, JournalEntryRow[]> | null = null;
  let linesByEntryId: Map<string, JournalLineRow[]> | null = null;

  for (const record of allRecords) {
    const manifest = manifestMap.get(record.moduleId);
    if (!manifest) continue;
    for (const tr of manifest.transitions) {
      const completesTo = tr.schedule?.completesTo;
      if (!completesTo || record.state !== completesTo) continue;
      const logs = logsByRecord.get(`${record.moduleId}:${record.id}`) ?? [];
      const completedHere = logs.some(
        (l) => l.action === "transition" && l.transitionId === tr.id && l.toState === completesTo,
      );
      if (!completedHere) continue;

      if (!entriesByKey || !linesByEntryId) {
        entriesByKey = new Map();
        for (const e of allEntries) {
          const k = `${e.moduleId}:${e.recordId}:${e.transitionId}`;
          const bucket = entriesByKey.get(k) ?? [];
          bucket.push(e);
          entriesByKey.set(k, bucket);
        }
        linesByEntryId = new Map();
        for (const l of allLines) {
          const bucket = linesByEntryId.get(l.journalEntryId) ?? [];
          bucket.push(l);
          linesByEntryId.set(l.journalEntryId, bucket);
        }
      }
      const installments = entriesByKey.get(`${record.moduleId}:${record.id}:${tr.id}`) ?? [];
      if (installments.some((e) => reversedIds.has(e.id))) continue;

      const { data } = computeDerivedFields(manifest, record.data, record.lines);
      for (const hook of tr.ledgerHooks) {
        for (const line of hook.entries) {
          if (line.amount.kind !== "straight_line") continue;
          const total = data[line.amount.totalField];
          let posted = 0;
          for (const e of installments) {
            for (const jl of linesByEntryId.get(e.id) ?? []) {
              if (jl.accountCode === line.accountCode && jl.side === line.side) {
                posted += jl.amountCents;
              }
            }
          }
          if (posted !== total) {
            throw new InvariantViolationError(
              `Straight-line schedule "${tr.id}" on record "${record.id}" completed to "${completesTo}" but posted ${posted} of total ${String(total)} on ${line.accountCode}/${line.side}`,
            );
          }
        }
      }
    }
  }
}

export interface InvariantReport {
  recordCount: number;
  journalEntryCount: number;
  journalLineCount: number;
  auditLogCount: number;
  outboxEventCount: number;
  globalDebitCents: number;
  globalCreditCents: number;
}

/**
 * Deterministically verifies all immutable kernel invariants across the entire database:
 *  1. Every journal entry has >= 2 lines, strictly positive integer amounts, valid accounts,
 *     and SUM(debits) === SUM(credits).
 *  2. Globally across the entire ledger, SUM(debits) === SUM(credits).
 *  3. Every module record is in a valid manifest state and its version matches 1 + updates + transitions.
 *  4. Every record has a complete, contiguous, RBAC-valid audit trail from its initial state
 *     to its current state, with no transitions originating from terminal states.
 *  5. Every non-kernel journal entry corresponds to an existing module record; kernel-owned
 *     entries (`kernel:*`) still satisfy all double-entry balance checks.
 *  6. Reversal Mirror Invariant: every reversing entry (`reversedEntryId !== null`) targets an
 *     existing entry, no two entries reverse the same original entry, and reversing lines are an
 *     exact debit/credit mirror of the original entry's lines.
 *  7. Outbox Atomicity: every transition, reversal, and period_close audit log has exactly 1
 *     matching outbox event, and no orphaned outbox events exist.
 *  8. Accounting Equation: Assets === Liabilities + Equity + Net Income (Retained Earnings).
 *  9. Cash Flow Reconciliation: Direct-Method Cash Flow Statement endingCashCents === balanceSheetCashCents.
 * 10. Trial Balance: `isBalanced === true`, totals equal the raw ledger totals, every line's
 *     debit/credit totals and normal-balance signed balance match the raw journal lines, lines
 *     cover exactly the accounts with postings (sorted by code), and per-type trial-balance
 *     totals agree with the Balance Sheet and Income Statement.
 * 11. Straight-line Schedules: every record that reached a scheduled transition's `completesTo`
 *     state through that transition, with none of its installments reversed, has posted exactly
 *     its `straight_line` total on every straight_line (accountCode, side) line.
 */
export async function assertKernelInvariants(
  db: KernelDatabase,
  manifests: readonly ModuleManifest[],
): Promise<InvariantReport> {
  const manifestMap = new Map(manifests.map((m) => [m.id, m]));

  const [allAccounts, allEntries, allLines, allRecords, allLogs, allOutboxEvents] =
    await Promise.all([
      db.select().from(accounts),
      db.select().from(journalEntries),
      db.select().from(journalLines),
      db.select().from(moduleRecords),
      db.select().from(auditLogs).orderBy(asc(auditLogs.createdAt)),
      db.select().from(outboxEvents).orderBy(asc(outboxEvents.createdAt)),
    ]);

  const accountCodes = new Set(allAccounts.map((a) => a.code));

  // 1 & 2. Double-entry ledger balance (per-transaction AND global)
  const linesByEntry = new Map<string, typeof allLines>();
  let globalDebitCents = 0;
  let globalCreditCents = 0;

  for (const line of allLines) {
    if (!Number.isSafeInteger(line.amountCents) || line.amountCents <= 0) {
      throw new InvariantViolationError(
        `Journal line "${line.id}" has non-positive or non-integer amount: ${line.amountCents}`,
      );
    }
    if (!accountCodes.has(line.accountCode)) {
      throw new InvariantViolationError(
        `Journal line "${line.id}" references non-existent account "${line.accountCode}"`,
      );
    }
    if (line.side === "debit") {
      globalDebitCents += line.amountCents;
    } else if (line.side === "credit") {
      globalCreditCents += line.amountCents;
    } else {
      throw new InvariantViolationError(
        `Journal line "${line.id}" has invalid side "${line.side}"`,
      );
    }

    const bucket = linesByEntry.get(line.journalEntryId) ?? [];
    bucket.push(line);
    linesByEntry.set(line.journalEntryId, bucket);
  }

  if (globalDebitCents !== globalCreditCents) {
    throw new InvariantViolationError(
      `Global ledger imbalance: SUM(debits)=${globalDebitCents} !== SUM(credits)=${globalCreditCents}`,
    );
  }

  for (const entry of allEntries) {
    const entryLines = linesByEntry.get(entry.id) ?? [];
    if (entryLines.length < 2) {
      throw new InvariantViolationError(
        `Journal entry "${entry.id}" has fewer than 2 lines (${entryLines.length})`,
      );
    }
    let txDebit = 0;
    let txCredit = 0;
    for (const line of entryLines) {
      if (line.side === "debit") txDebit += line.amountCents;
      else txCredit += line.amountCents;
    }
    if (txDebit !== txCredit || txDebit <= 0) {
      throw new InvariantViolationError(
        `Transaction "${entry.id}" is unbalanced: debits=${txDebit}, credits=${txCredit}`,
      );
    }
  }

  // 3 & 4. Record state, version monotonicity, and RBAC-verified audit trail chain
  const logsByRecord = new Map<string, typeof allLogs>();
  for (const log of allLogs) {
    if (log.moduleId.startsWith("kernel:")) continue;
    const key = `${log.moduleId}:${log.recordId}`;
    const bucket = logsByRecord.get(key) ?? [];
    bucket.push(log);
    logsByRecord.set(key, bucket);
  }

  const recordKeySet = new Set<string>();
  for (const record of allRecords) {
    const manifest = manifestMap.get(record.moduleId);
    if (!manifest) {
      throw new InvariantViolationError(
        `Record "${record.id}" references unregistered module "${record.moduleId}"`,
      );
    }
    recordKeySet.add(`${record.moduleId}:${record.id}`);

    const stateDef = getStateDefinition(manifest, record.state);
    if (!stateDef) {
      throw new InvariantViolationError(
        `Record "${record.id}" is in undeclared state "${record.state}"`,
      );
    }

    const recordLogs = logsByRecord.get(`${record.moduleId}:${record.id}`) ?? [];
    if (recordLogs.length === 0) {
      throw new InvariantViolationError(`Record "${record.id}" is missing audit trail entries`);
    }

    const firstLog = recordLogs[0];
    const initialState = getInitialState(manifest);
    if (!firstLog || firstLog.action !== "create" || firstLog.toState !== initialState.id) {
      throw new InvariantViolationError(
        `Record "${record.id}" audit trail must start with create -> "${initialState.id}"`,
      );
    }

    let expectedState = initialState.id;
    let mutationCount = 0;

    for (const log of recordLogs.slice(1)) {
      if (log.action === "update") {
        const currentDef = getStateDefinition(manifest, expectedState);
        if (currentDef?.terminal) {
          throw new InvariantViolationError(
            `Record "${record.id}" was updated while in terminal state "${expectedState}"`,
          );
        }
        mutationCount += 1;
      } else if (log.action === "transition") {
        if (!log.transitionId) {
          throw new InvariantViolationError(
            `Transition audit log "${log.id}" missing transitionId`,
          );
        }
        const tr = getTransitionDefinition(manifest, log.transitionId);
        if (!tr) {
          throw new InvariantViolationError(
            `Audit log "${log.id}" references unknown transition "${log.transitionId}"`,
          );
        }
        if (log.fromState !== expectedState) {
          throw new InvariantViolationError(
            `Audit chain discontinuity for record "${record.id}": expected fromState "${expectedState}", got "${log.fromState}"`,
          );
        }
        const legalTargets = [tr.to, tr.schedule?.completesTo].filter(
          (state): state is string => state !== undefined,
        );
        if (!tr.from.includes(log.fromState) || !legalTargets.includes(log.toState ?? "")) {
          throw new InvariantViolationError(
            `Audit log "${log.id}" recorded illegal transition ${log.fromState} -> ${log.toState} for "${tr.id}"`,
          );
        }
        const authorized = log.actorRoles.some((role) => tr.allowedRoles.includes(role));
        if (!authorized) {
          throw new InvariantViolationError(
            `RBAC invariant breached in audit log "${log.id}": actor roles [${log.actorRoles.join(", ")}] not in [${tr.allowedRoles.join(", ")}]`,
          );
        }
        expectedState = log.toState ?? tr.to;
        mutationCount += 1;
      }
    }

    if (expectedState !== record.state) {
      throw new InvariantViolationError(
        `Record "${record.id}" state "${record.state}" disagrees with audit chain final state "${expectedState}"`,
      );
    }

    if (record.version !== 1 + mutationCount) {
      throw new InvariantViolationError(
        `Record "${record.id}" version mismatch: expected ${1 + mutationCount}, found ${record.version}`,
      );
    }
  }

  // 5. Every non-kernel journal entry belongs to an existing record
  for (const entry of allEntries) {
    if (entry.moduleId.startsWith("kernel:")) continue;
    const key = `${entry.moduleId}:${entry.recordId}`;
    if (!recordKeySet.has(key)) {
      throw new InvariantViolationError(
        `Orphaned journal entry "${entry.id}" references missing record "${key}"`,
      );
    }
  }

  // 11. Straight-line schedule totals for completed schedules
  checkStraightLineSchedules(allRecords, allEntries, allLines, logsByRecord, manifestMap);

  // 6. Reversal Mirror Invariant: every reversing entry targets an existing entry,
  //    no two entries reverse the same original entry, and lines are an exact debit/credit mirror.
  const entriesById = new Map(allEntries.map((e) => [e.id, e]));
  const reversedTargetIds = new Set<string>();

  for (const entry of allEntries) {
    if (entry.reversedEntryId === null) continue;
    if (entry.reversedEntryId === entry.id) {
      throw new InvariantViolationError(
        `Reversing journal entry "${entry.id}" cannot reference itself`,
      );
    }

    const original = entriesById.get(entry.reversedEntryId);
    if (!original) {
      throw new InvariantViolationError(
        `Reversing journal entry "${entry.id}" references missing original entry "${entry.reversedEntryId}"`,
      );
    }

    if (reversedTargetIds.has(entry.reversedEntryId)) {
      throw new InvariantViolationError(
        `Multiple reversing entries target the same original journal entry "${entry.reversedEntryId}"`,
      );
    }
    reversedTargetIds.add(entry.reversedEntryId);

    const origLines = linesByEntry.get(original.id) ?? [];
    const revLines = linesByEntry.get(entry.id) ?? [];
    if (origLines.length !== revLines.length) {
      throw new InvariantViolationError(
        `Reversing journal entry "${entry.id}" has ${revLines.length} lines, expected ${origLines.length} to mirror "${original.id}"`,
      );
    }

    const expectedMirrorCounts = new Map<string, number>();
    for (const line of origLines) {
      const mirroredSide = line.side === "debit" ? "credit" : "debit";
      const signature = `${line.accountCode}|${mirroredSide}|${line.amountCents}`;
      expectedMirrorCounts.set(signature, (expectedMirrorCounts.get(signature) ?? 0) + 1);
    }

    for (const line of revLines) {
      const signature = `${line.accountCode}|${line.side}|${line.amountCents}`;
      const remaining = expectedMirrorCounts.get(signature) ?? 0;
      if (remaining <= 0) {
        throw new InvariantViolationError(
          `Reversing journal entry "${entry.id}" line (${line.accountCode}, ${line.side}, ${line.amountCents}) does not mirror original entry "${original.id}"`,
        );
      }
      expectedMirrorCounts.set(signature, remaining - 1);
    }
  }

  // 7. Outbox Atomicity: every transition, reversal, and period_close audit log has
  //    exactly 1 matching outbox event, and no orphaned outbox events exist.
  const outboxExpectedActions = new Set(["transition", "reversal", "period_close"]);
  const outboxParentLogsById = new Map<string, (typeof allLogs)[number]>();
  for (const log of allLogs) {
    if (outboxExpectedActions.has(log.action)) {
      outboxParentLogsById.set(log.id, log);
    }
  }

  const outboxCountByAuditLog = new Map<string, number>();
  for (const evt of allOutboxEvents) {
    const parentLog = outboxParentLogsById.get(evt.auditLogId);
    if (!parentLog) {
      throw new InvariantViolationError(
        `Orphaned outbox event "${evt.id}" references missing or non-emitting audit log "${evt.auditLogId}"`,
      );
    }
    if (
      evt.moduleId !== parentLog.moduleId ||
      evt.recordId !== parentLog.recordId ||
      evt.transitionId !== parentLog.transitionId
    ) {
      throw new InvariantViolationError(
        `Outbox event "${evt.id}" metadata disagrees with audit log "${parentLog.id}"`,
      );
    }
    outboxCountByAuditLog.set(evt.auditLogId, (outboxCountByAuditLog.get(evt.auditLogId) ?? 0) + 1);
  }

  for (const [auditLogId, parentLog] of outboxParentLogsById) {
    const count = outboxCountByAuditLog.get(auditLogId) ?? 0;
    if (count !== 1) {
      throw new InvariantViolationError(
        `Outbox atomicity violated for ${parentLog.action} audit log "${auditLogId}": expected 1 outbox event, found ${count}`,
      );
    }
  }

  // 8. Accounting Equation: Assets === Liabilities + Equity + Net Income (Retained Earnings)
  const statements = await getFinancialStatements(db);
  if (!statements.balanceSheet.equationHolds) {
    throw new InvariantViolationError(
      `Accounting equation violated: Assets (${statements.balanceSheet.totalAssetsCents}) !== Liabilities (${statements.balanceSheet.totalLiabilitiesCents}) + Equity (${statements.balanceSheet.totalEquityCents}) + Retained Earnings (${statements.balanceSheet.retainedEarningsCents}) = ${statements.balanceSheet.totalLiabilitiesAndEquityCents}`,
    );
  }

  // 9. Cash Flow Reconciliation: Direct-Method ending cash equals Balance Sheet cash (1000)
  const cashFlow = await getCashFlowStatement(db);
  if (!cashFlow.reconcilesWithBalanceSheet) {
    throw new InvariantViolationError(
      `Cash flow reconciliation violated for account "${cashFlow.cashAccountCode}": endingCashCents (${cashFlow.endingCashCents}) !== balanceSheetCashCents (${cashFlow.balanceSheetCashCents})`,
    );
  }

  // 10. Trial Balance: balanced, consistent with raw journal lines and with the statements
  const trialBalance = statements.trialBalance;
  if (!trialBalance.isBalanced) {
    throw new InvariantViolationError(
      `Trial balance is not balanced: totalDebitCents (${trialBalance.totalDebitCents}) !== totalCreditCents (${trialBalance.totalCreditCents})`,
    );
  }
  if (
    trialBalance.totalDebitCents !== globalDebitCents ||
    trialBalance.totalCreditCents !== globalCreditCents
  ) {
    throw new InvariantViolationError(
      `Trial balance totals (${trialBalance.totalDebitCents}/${trialBalance.totalCreditCents}) disagree with ledger totals (${globalDebitCents}/${globalCreditCents})`,
    );
  }

  const rawTotalsByCode = new Map<string, { debitCents: number; creditCents: number }>();
  for (const line of allLines) {
    const totals = rawTotalsByCode.get(line.accountCode) ?? { debitCents: 0, creditCents: 0 };
    if (line.side === "debit") totals.debitCents += line.amountCents;
    else totals.creditCents += line.amountCents;
    rawTotalsByCode.set(line.accountCode, totals);
  }
  if (trialBalance.lines.length !== rawTotalsByCode.size) {
    throw new InvariantViolationError(
      `Trial balance has ${trialBalance.lines.length} lines but ${rawTotalsByCode.size} accounts have postings`,
    );
  }

  const accountsByCode = new Map(allAccounts.map((a) => [a.code, a]));
  const typeDebitMinusCredit = new Map<string, number>();
  let previousCode: string | null = null;
  for (const tbLine of trialBalance.lines) {
    if (previousCode !== null && !(previousCode < tbLine.accountCode)) {
      throw new InvariantViolationError(
        `Trial balance lines are not strictly sorted by accountCode ("${previousCode}" before "${tbLine.accountCode}")`,
      );
    }
    previousCode = tbLine.accountCode;

    const raw = rawTotalsByCode.get(tbLine.accountCode);
    const acct = accountsByCode.get(tbLine.accountCode);
    if (!raw || !acct) {
      throw new InvariantViolationError(
        `Trial balance line for account "${tbLine.accountCode}" has no matching postings or account`,
      );
    }
    if (raw.debitCents !== tbLine.debitCents || raw.creditCents !== tbLine.creditCents) {
      throw new InvariantViolationError(
        `Trial balance line "${tbLine.accountCode}" totals (${tbLine.debitCents}/${tbLine.creditCents}) disagree with journal lines (${raw.debitCents}/${raw.creditCents})`,
      );
    }
    const expectedBalance =
      acct.normalBalance === "credit"
        ? raw.creditCents - raw.debitCents
        : raw.debitCents - raw.creditCents;
    if (tbLine.balanceCents !== expectedBalance) {
      throw new InvariantViolationError(
        `Trial balance line "${tbLine.accountCode}" balanceCents (${tbLine.balanceCents}) !== normal-balance signed net (${expectedBalance})`,
      );
    }
    typeDebitMinusCredit.set(
      tbLine.accountType,
      (typeDebitMinusCredit.get(tbLine.accountType) ?? 0) + raw.debitCents - raw.creditCents,
    );
  }

  const net = (type: string): number => typeDebitMinusCredit.get(type) ?? 0;
  const statementChecks: Array<[string, number, number]> = [
    ["assets", statements.balanceSheet.totalAssetsCents, net("asset")],
    ["liabilities", statements.balanceSheet.totalLiabilitiesCents, -net("liability")],
    ["equity", statements.balanceSheet.totalEquityCents, -net("equity")],
    ["revenue", statements.incomeStatement.totalRevenueCents, -net("revenue")],
    ["expenses", statements.incomeStatement.totalExpenseCents, net("expense")],
  ];
  for (const [label, statementCents, trialBalanceCents] of statementChecks) {
    if (statementCents !== trialBalanceCents) {
      throw new InvariantViolationError(
        `Trial balance ${label} (${trialBalanceCents}) disagree with financial statements (${statementCents})`,
      );
    }
  }

  return {
    recordCount: allRecords.length,
    journalEntryCount: allEntries.length,
    journalLineCount: allLines.length,
    auditLogCount: allLogs.length,
    outboxEventCount: allOutboxEvents.length,
    globalDebitCents,
    globalCreditCents,
  };
}
