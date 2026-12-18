export type OfflineIntentStatus = "pending" | "deferred" | "synced" | "rejected";

export interface OfflineIntentRow {
  id: string;
  idempotencyKey: string;
  moduleId: string;
  recordId: string;
  transitionId: string;
  actorId: string;
  actorName: string | null;
  actorRoles: string[];
  reason: string | null;
  postingDate: string | null;
  expectedVersion: number | null;
  capturePayload: Record<string, unknown> | null;
  status: OfflineIntentStatus;
  retryable: boolean;
  attempts: number;
  httpStatus: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  syncedAt: string | null;
}

export interface IntentUpdatePatch {
  status?: OfflineIntentStatus;
  retryable?: boolean;
  attempts?: number;
  httpStatus?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  updatedAt: string;
  syncedAt?: string | null;
}

export interface IntentStore {
  init(): Promise<void>;
  insert(intent: OfflineIntentRow): Promise<OfflineIntentRow>;
  getById(id: string): Promise<OfflineIntentRow | null>;
  getByIdempotencyKey(idempotencyKey: string): Promise<OfflineIntentRow | null>;
  listAll(): Promise<OfflineIntentRow[]>;
  listByStatus(statuses: readonly OfflineIntentStatus[]): Promise<OfflineIntentRow[]>;
  update(id: string, patch: IntentUpdatePatch): Promise<OfflineIntentRow>;
  deleteSynced(): Promise<number>;
}

export type SqliteBindValue = string | number | null | Uint8Array | boolean;

export interface ExpoSqliteRunResult {
  changes: number;
  lastInsertRowId: number;
}

/**
 * Minimal structural adapter matching `expo-sqlite`'s `SQLiteDatabase` async API.
 * Plugs directly into `SQLite.openDatabaseAsync(...)` on iOS/Android while keeping
 * Node/Vitest execution free of native React Native bindings.
 */
export interface ExpoSqliteLike {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params?: readonly SqliteBindValue[]): Promise<ExpoSqliteRunResult>;
  getAllAsync<T>(source: string, params?: readonly SqliteBindValue[]): Promise<T[]>;
  getFirstAsync<T>(source: string, params?: readonly SqliteBindValue[]): Promise<T | null>;
}

export const OFFLINE_QUEUE_SQL = `
CREATE TABLE IF NOT EXISTS offline_intents (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  module_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  transition_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT,
  actor_roles_json TEXT NOT NULL,
  reason TEXT,
  posting_date TEXT,
  expected_version INTEGER,
  capture_payload_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'deferred', 'synced', 'rejected')),
  retryable INTEGER NOT NULL DEFAULT 1,
  attempts INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  synced_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_offline_intents_status_seq
  ON offline_intents (status, seq ASC);

CREATE INDEX IF NOT EXISTS idx_offline_intents_module_record
  ON offline_intents (module_id, record_id);
`.trim();

interface RawSqliteIntentRow {
  id: string;
  idempotency_key: string;
  module_id: string;
  record_id: string;
  transition_id: string;
  actor_id: string;
  actor_name: string | null;
  actor_roles_json: string;
  reason: string | null;
  posting_date: string | null;
  expected_version: number | null;
  capture_payload_json: string | null;
  status: string;
  retryable: number;
  attempts: number;
  http_status: number | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
}

const VALID_STATUSES: ReadonlySet<string> = new Set<OfflineIntentStatus>([
  "pending",
  "deferred",
  "synced",
  "rejected",
]);

function parseStatus(value: string): OfflineIntentStatus {
  if (VALID_STATUSES.has(value)) {
    return value as OfflineIntentStatus;
  }
  throw new Error(`Invalid persisted offline intent status "${value}"`);
}

function parseActorRoles(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((item): item is string => typeof item === "string");
}

function parseCapturePayload(raw: string | null): Record<string, unknown> | null {
  if (raw === null) {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function mapSqliteRow(row: RawSqliteIntentRow): OfflineIntentRow {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    moduleId: row.module_id,
    recordId: row.record_id,
    transitionId: row.transition_id,
    actorId: row.actor_id,
    actorName: row.actor_name,
    actorRoles: parseActorRoles(row.actor_roles_json),
    reason: row.reason,
    postingDate: row.posting_date,
    expectedVersion: row.expected_version,
    capturePayload: parseCapturePayload(row.capture_payload_json),
    status: parseStatus(row.status),
    retryable: row.retryable === 1,
    attempts: row.attempts,
    httpStatus: row.http_status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncedAt: row.synced_at,
  };
}

function cloneIntentRow(row: OfflineIntentRow): OfflineIntentRow {
  return {
    ...row,
    actorRoles: [...row.actorRoles],
    capturePayload: row.capturePayload ? { ...row.capturePayload } : null,
  };
}

const SELECT_COLUMNS = `
  id,
  idempotency_key,
  module_id,
  record_id,
  transition_id,
  actor_id,
  actor_name,
  actor_roles_json,
  reason,
  posting_date,
  expected_version,
  capture_payload_json,
  status,
  retryable,
  attempts,
  http_status,
  error_code,
  error_message,
  created_at,
  updated_at,
  synced_at
`.trim();

/**
 * Creates a durable `expo-sqlite`-backed `IntentStore` using parameterized SQL.
 */
export function createExpoSqliteStore(db: ExpoSqliteLike): IntentStore {
  return {
    async init(): Promise<void> {
      await db.execAsync(OFFLINE_QUEUE_SQL);
    },

    async insert(intent: OfflineIntentRow): Promise<OfflineIntentRow> {
      const snapshot = cloneIntentRow(intent);
      await db.runAsync(
        `INSERT INTO offline_intents (
          id,
          idempotency_key,
          module_id,
          record_id,
          transition_id,
          actor_id,
          actor_name,
          actor_roles_json,
          reason,
          posting_date,
          expected_version,
          capture_payload_json,
          status,
          retryable,
          attempts,
          http_status,
          error_code,
          error_message,
          created_at,
          updated_at,
          synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          snapshot.id,
          snapshot.idempotencyKey,
          snapshot.moduleId,
          snapshot.recordId,
          snapshot.transitionId,
          snapshot.actorId,
          snapshot.actorName,
          JSON.stringify(snapshot.actorRoles),
          snapshot.reason,
          snapshot.postingDate,
          snapshot.expectedVersion,
          snapshot.capturePayload ? JSON.stringify(snapshot.capturePayload) : null,
          snapshot.status,
          snapshot.retryable ? 1 : 0,
          snapshot.attempts,
          snapshot.httpStatus,
          snapshot.errorCode,
          snapshot.errorMessage,
          snapshot.createdAt,
          snapshot.updatedAt,
          snapshot.syncedAt,
        ],
      );
      return snapshot;
    },

    async getById(id: string): Promise<OfflineIntentRow | null> {
      const row = await db.getFirstAsync<RawSqliteIntentRow>(
        `SELECT ${SELECT_COLUMNS} FROM offline_intents WHERE id = ? LIMIT 1`,
        [id],
      );
      return row ? mapSqliteRow(row) : null;
    },

    async getByIdempotencyKey(idempotencyKey: string): Promise<OfflineIntentRow | null> {
      const row = await db.getFirstAsync<RawSqliteIntentRow>(
        `SELECT ${SELECT_COLUMNS} FROM offline_intents WHERE idempotency_key = ? LIMIT 1`,
        [idempotencyKey],
      );
      return row ? mapSqliteRow(row) : null;
    },

    async listAll(): Promise<OfflineIntentRow[]> {
      const rows = await db.getAllAsync<RawSqliteIntentRow>(
        `SELECT ${SELECT_COLUMNS} FROM offline_intents ORDER BY seq ASC`,
      );
      return rows.map(mapSqliteRow);
    },

    async listByStatus(statuses: readonly OfflineIntentStatus[]): Promise<OfflineIntentRow[]> {
      if (statuses.length === 0) {
        return [];
      }
      const placeholders = statuses.map(() => "?").join(", ");
      const rows = await db.getAllAsync<RawSqliteIntentRow>(
        `SELECT ${SELECT_COLUMNS} FROM offline_intents WHERE status IN (${placeholders}) ORDER BY seq ASC`,
        [...statuses],
      );
      return rows.map(mapSqliteRow);
    },

    async update(id: string, patch: IntentUpdatePatch): Promise<OfflineIntentRow> {
      const existing = await this.getById(id);
      if (!existing) {
        throw new Error(`Offline intent "${id}" not found`);
      }

      const next: OfflineIntentRow = {
        ...existing,
        status: patch.status ?? existing.status,
        retryable: patch.retryable ?? existing.retryable,
        attempts: patch.attempts ?? existing.attempts,
        httpStatus: patch.httpStatus !== undefined ? patch.httpStatus : existing.httpStatus,
        errorCode: patch.errorCode !== undefined ? patch.errorCode : existing.errorCode,
        errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        updatedAt: patch.updatedAt,
        syncedAt: patch.syncedAt !== undefined ? patch.syncedAt : existing.syncedAt,
      };

      await db.runAsync(
        `UPDATE offline_intents
         SET status = ?,
             retryable = ?,
             attempts = ?,
             http_status = ?,
             error_code = ?,
             error_message = ?,
             updated_at = ?,
             synced_at = ?
         WHERE id = ?`,
        [
          next.status,
          next.retryable ? 1 : 0,
          next.attempts,
          next.httpStatus,
          next.errorCode,
          next.errorMessage,
          next.updatedAt,
          next.syncedAt,
          id,
        ],
      );

      return cloneIntentRow(next);
    },

    async deleteSynced(): Promise<number> {
      const result = await db.runAsync("DELETE FROM offline_intents WHERE status = ?", ["synced"]);
      return result.changes;
    },
  };
}

/**
 * Deterministic in-memory `IntentStore` preserving strict FIFO insertion order
 * and unique `id` / `idempotencyKey` constraints for unit and integration tests.
 */
export function createInMemoryIntentStore(): IntentStore {
  const rowsById = new Map<string, OfflineIntentRow>();
  const idByIdempotencyKey = new Map<string, string>();

  return {
    async init(): Promise<void> {
      // No-op for in-memory store
    },

    async insert(intent: OfflineIntentRow): Promise<OfflineIntentRow> {
      if (rowsById.has(intent.id)) {
        throw new Error(`Duplicate offline intent id "${intent.id}"`);
      }
      if (idByIdempotencyKey.has(intent.idempotencyKey)) {
        throw new Error(`Duplicate offline intent idempotencyKey "${intent.idempotencyKey}"`);
      }
      const snapshot = cloneIntentRow(intent);
      rowsById.set(snapshot.id, snapshot);
      idByIdempotencyKey.set(snapshot.idempotencyKey, snapshot.id);
      return cloneIntentRow(snapshot);
    },

    async getById(id: string): Promise<OfflineIntentRow | null> {
      const found = rowsById.get(id);
      return found ? cloneIntentRow(found) : null;
    },

    async getByIdempotencyKey(idempotencyKey: string): Promise<OfflineIntentRow | null> {
      const id = idByIdempotencyKey.get(idempotencyKey);
      if (!id) {
        return null;
      }
      const found = rowsById.get(id);
      return found ? cloneIntentRow(found) : null;
    },

    async listAll(): Promise<OfflineIntentRow[]> {
      return [...rowsById.values()].map(cloneIntentRow);
    },

    async listByStatus(statuses: readonly OfflineIntentStatus[]): Promise<OfflineIntentRow[]> {
      if (statuses.length === 0) {
        return [];
      }
      const allowed = new Set(statuses);
      const matched: OfflineIntentRow[] = [];
      for (const row of rowsById.values()) {
        if (allowed.has(row.status)) {
          matched.push(cloneIntentRow(row));
        }
      }
      return matched;
    },

    async update(id: string, patch: IntentUpdatePatch): Promise<OfflineIntentRow> {
      const existing = rowsById.get(id);
      if (!existing) {
        throw new Error(`Offline intent "${id}" not found`);
      }
      const next: OfflineIntentRow = {
        ...existing,
        status: patch.status ?? existing.status,
        retryable: patch.retryable ?? existing.retryable,
        attempts: patch.attempts ?? existing.attempts,
        httpStatus: patch.httpStatus !== undefined ? patch.httpStatus : existing.httpStatus,
        errorCode: patch.errorCode !== undefined ? patch.errorCode : existing.errorCode,
        errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        updatedAt: patch.updatedAt,
        syncedAt: patch.syncedAt !== undefined ? patch.syncedAt : existing.syncedAt,
      };
      rowsById.set(id, next);
      return cloneIntentRow(next);
    },

    async deleteSynced(): Promise<number> {
      let deleted = 0;
      for (const [id, row] of rowsById.entries()) {
        if (row.status === "synced") {
          rowsById.delete(id);
          idByIdempotencyKey.delete(row.idempotencyKey);
          deleted += 1;
        }
      }
      return deleted;
    },
  };
}
