import type { RecordData, RecordLines } from "@tenon/manifest-sdk";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const accounts = pgTable("accounts", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  normalBalance: text("normal_balance").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const fiscalPeriods = pgTable("fiscal_periods", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  startDate: timestamp("start_date", { withTimezone: true }).notNull(),
  endDate: timestamp("end_date", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("open"),
  lockedBy: text("locked_by"),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: text("id").primaryKey(),
    moduleId: text("module_id").notNull(),
    recordId: text("record_id").notNull(),
    transitionId: text("transition_id").notNull(),
    postingDate: timestamp("posting_date", { withTimezone: true }).notNull(),
    periodId: text("period_id").references(() => fiscalPeriods.id),
    description: text("description").notNull(),
    actorId: text("actor_id").notNull(),
    idempotencyKey: text("idempotency_key").unique(),
    reversedEntryId: text("reversed_entry_id").unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_journal_entries_record").on(t.moduleId, t.recordId)],
);

export const journalLines = pgTable(
  "journal_lines",
  {
    id: text("id").primaryKey(),
    journalEntryId: text("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "cascade" }),
    accountCode: text("account_code")
      .notNull()
      .references(() => accounts.code),
    side: text("side").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    memo: text("memo"),
  },
  (t) => [
    index("idx_journal_lines_entry").on(t.journalEntryId),
    index("idx_journal_lines_account").on(t.accountCode),
  ],
);

export const moduleRecords = pgTable(
  "module_records",
  {
    id: text("id").primaryKey(),
    moduleId: text("module_id").notNull(),
    state: text("state").notNull(),
    data: jsonb("data").$type<RecordData>().notNull(),
    lines: jsonb("lines").$type<RecordLines>().notNull().default({}),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_module_records_module").on(t.moduleId),
    index("idx_module_records_module_state").on(t.moduleId, t.state),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    moduleId: text("module_id").notNull(),
    recordId: text("record_id").notNull(),
    action: text("action").notNull(),
    transitionId: text("transition_id"),
    fromState: text("from_state"),
    toState: text("to_state"),
    actorId: text("actor_id").notNull(),
    actorRoles: jsonb("actor_roles").$type<string[]>().notNull(),
    reason: text("reason"),
    diff: jsonb("diff").$type<Record<string, { before: unknown; after: unknown }> | null>(),
    journalEntryId: text("journal_entry_id").references(() => journalEntries.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_audit_logs_record").on(t.moduleId, t.recordId)],
);

export type OutboxEventStatus = "pending" | "dispatched" | "failed";

export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: text("id").primaryKey(),
    topic: text("topic").notNull(),
    moduleId: text("module_id").notNull(),
    recordId: text("record_id").notNull(),
    transitionId: text("transition_id").notNull(),
    auditLogId: text("audit_log_id")
      .notNull()
      .references(() => auditLogs.id),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").$type<OutboxEventStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_outbox_events_status_created").on(t.status, t.createdAt),
    index("idx_outbox_events_audit_log").on(t.auditLogId),
  ],
);

export const kernelSchema = {
  accounts,
  fiscalPeriods,
  journalEntries,
  journalLines,
  moduleRecords,
  auditLogs,
  outboxEvents,
};

export type AccountRow = typeof accounts.$inferSelect;
export type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;
export type JournalEntryRow = typeof journalEntries.$inferSelect;
export type JournalLineRow = typeof journalLines.$inferSelect;
export type ModuleRecordRow = typeof moduleRecords.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
export type OutboxEventRow = typeof outboxEvents.$inferSelect;

/**
 * Authoritative PostgreSQL DDL for the immutable kernel schema,
 * including database-level CHECK constraints for double-entry integrity.
 */
export const KERNEL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS accounts (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fiscal_periods (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  start_date TIMESTAMPTZ NOT NULL,
  end_date TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked', 'closed')),
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  module_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  transition_id TEXT NOT NULL,
  posting_date TIMESTAMPTZ NOT NULL,
  period_id TEXT REFERENCES fiscal_periods(id),
  description TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  reversed_entry_id TEXT UNIQUE REFERENCES journal_entries(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_record
  ON journal_entries (module_id, record_id);

CREATE TABLE IF NOT EXISTS journal_lines (
  id TEXT PRIMARY KEY,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_code TEXT NOT NULL REFERENCES accounts(code),
  side TEXT NOT NULL CHECK (side IN ('debit', 'credit')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  memo TEXT
);

CREATE INDEX IF NOT EXISTS idx_journal_lines_entry
  ON journal_lines (journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account
  ON journal_lines (account_code);

CREATE TABLE IF NOT EXISTS module_records (
  id TEXT PRIMARY KEY,
  module_id TEXT NOT NULL,
  state TEXT NOT NULL,
  data JSONB NOT NULL,
  lines JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_module_records_module
  ON module_records (module_id);
CREATE INDEX IF NOT EXISTS idx_module_records_module_state
  ON module_records (module_id, state);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  module_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'transition', 'period_lock', 'period_close', 'reversal')),
  transition_id TEXT,
  from_state TEXT,
  to_state TEXT,
  actor_id TEXT NOT NULL,
  actor_roles JSONB NOT NULL,
  reason TEXT,
  diff JSONB,
  journal_entry_id TEXT REFERENCES journal_entries(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_record
  ON audit_logs (module_id, record_id);

CREATE TABLE IF NOT EXISTS outbox_events (
  id TEXT PRIMARY KEY,
  topic TEXT NOT NULL,
  module_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  transition_id TEXT NOT NULL,
  audit_log_id TEXT NOT NULL REFERENCES audit_logs(id),
  payload JSONB NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  dispatched_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_outbox_events_status_created
  ON outbox_events (status, created_at);
CREATE INDEX IF NOT EXISTS idx_outbox_events_audit_log
  ON outbox_events (audit_log_id);
`;

export interface SqlExecClient {
  exec(sql: string): Promise<unknown>;
}

export async function bootstrapKernelSchema(client: SqlExecClient): Promise<void> {
  await client.exec(KERNEL_SCHEMA_SQL);
}
