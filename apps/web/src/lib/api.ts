import type { ModuleManifest, RecordData, RecordLines } from "@tenon/manifest-sdk";
import type { ScheduleRunResultDto } from "../reports/SchedulesPanel.js";
import type { AccountLedgerDto, TrialBalanceDto } from "../reports/TrialBalanceView.js";

export type {
  ScheduleRunItemDto,
  ScheduleRunResultDto,
  ScheduleSkipDto,
  ScheduleSkipReason,
} from "../reports/SchedulesPanel.js";

export interface ActorIdentity {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export interface RecordDto {
  id: string;
  moduleId: string;
  state: string;
  data: RecordData;
  lines: RecordLines;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogDto {
  id: string;
  moduleId: string;
  recordId: string;
  action: "create" | "update" | "transition" | "period_lock";
  transitionId: string | null;
  fromState: string | null;
  toState: string | null;
  actorId: string;
  actorRoles: string[];
  reason: string | null;
  diff: Record<string, { before: unknown; after: unknown }> | null;
  journalEntryId: string | null;
  createdAt: string;
}

export interface JournalLineDto {
  id: string;
  journalEntryId: string;
  accountCode: string;
  side: "debit" | "credit";
  amountCents: number;
  memo: string | null;
}

export interface JournalEntryDto {
  entry: {
    id: string;
    moduleId: string;
    recordId: string;
    transitionId: string;
    postingDate: string;
    periodId: string | null;
    description: string;
    actorId: string;
    reversedEntryId?: string | null;
    createdAt: string;
  };
  lines: JournalLineDto[];
}

export interface FiscalPeriodDto {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: "open" | "locked" | "closed";
  lockedBy: string | null;
  lockedAt: string | null;
}

export class ApiError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function apiFetch<T>(path: string, actor: ActorIdentity, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("x-tenon-actor-id", actor.id);
  headers.set("x-tenon-actor-name", actor.name);
  headers.set("x-tenon-actor-roles", actor.roles.join(","));
  if (init?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let payload: ({ error?: { code: string; message: string } } & T) | undefined;
  try {
    payload =
      text.length > 0
        ? (JSON.parse(text) as { error?: { code: string; message: string } } & T)
        : undefined;
  } catch {
    payload = undefined;
  }

  if (!res.ok) {
    throw new ApiError(
      payload?.error?.code ?? `HTTP_${res.status}`,
      payload?.error?.message ?? (text.trim() || `Request failed (${res.status})`),
      res.status,
    );
  }
  if (payload === undefined) {
    throw new ApiError("INVALID_RESPONSE", "Expected JSON response from kernel", res.status);
  }
  return payload;
}

export async function fetchModules(actor: ActorIdentity): Promise<ModuleManifest[]> {
  const res = await apiFetch<{ modules: ModuleManifest[] }>("/api/modules", actor);
  return res.modules;
}

export async function fetchModuleRecords(
  moduleId: string,
  actor: ActorIdentity,
): Promise<RecordDto[]> {
  const res = await apiFetch<{ records: RecordDto[] }>(
    `/api/modules/${encodeURIComponent(moduleId)}/records`,
    actor,
  );
  return res.records;
}

export async function fetchRecordDetail(
  moduleId: string,
  recordId: string,
  actor: ActorIdentity,
): Promise<{
  record: RecordDto;
  auditLogs: AuditLogDto[];
  journalEntries: JournalEntryDto[];
}> {
  return apiFetch(
    `/api/modules/${encodeURIComponent(moduleId)}/records/${encodeURIComponent(recordId)}`,
    actor,
  );
}

export async function createModuleRecord(
  moduleId: string,
  payload: { data: RecordData; lines: RecordLines },
  actor: ActorIdentity,
): Promise<{ record: RecordDto }> {
  return apiFetch(`/api/modules/${encodeURIComponent(moduleId)}/records`, actor, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateModuleRecord(
  moduleId: string,
  recordId: string,
  payload: { data?: Partial<RecordData>; lines?: RecordLines; expectedVersion?: number },
  actor: ActorIdentity,
): Promise<{ record: RecordDto }> {
  return apiFetch(
    `/api/modules/${encodeURIComponent(moduleId)}/records/${encodeURIComponent(recordId)}`,
    actor,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export async function triggerTransition(
  moduleId: string,
  recordId: string,
  transitionId: string,
  payload: { reason?: string; expectedVersion?: number },
  actor: ActorIdentity,
): Promise<{ record: RecordDto; auditLog: AuditLogDto; journalEntries: JournalEntryDto[] }> {
  return apiFetch(
    `/api/modules/${encodeURIComponent(moduleId)}/records/${encodeURIComponent(recordId)}/transitions/${encodeURIComponent(transitionId)}`,
    actor,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

function periodQuery(periodId: string | null | undefined): string {
  return periodId ? `?periodId=${encodeURIComponent(periodId)}` : "";
}

/** Trial balance; with `periodId`, as of that fiscal period's end. */
export async function fetchTrialBalance(
  actor: ActorIdentity,
  periodId?: string | null,
): Promise<TrialBalanceDto> {
  return apiFetch<TrialBalanceDto>(`/api/ledger/trial-balance${periodQuery(periodId)}`, actor);
}

export async function fetchAccountLedger(
  accountCode: string,
  actor: ActorIdentity,
): Promise<AccountLedgerDto> {
  return apiFetch(`/api/ledger/accounts/${encodeURIComponent(accountCode)}/entries`, actor);
}

export async function fetchJournalEntries(actor: ActorIdentity): Promise<JournalEntryDto[]> {
  const res = await apiFetch<{ entries: JournalEntryDto[] }>("/api/ledger/entries", actor);
  return res.entries;
}

export async function fetchPeriods(actor: ActorIdentity): Promise<FiscalPeriodDto[]> {
  const res = await apiFetch<{ periods: FiscalPeriodDto[] }>("/api/periods", actor);
  return res.periods;
}

export async function updatePeriodStatus(
  periodId: string,
  status: "open" | "locked" | "closed",
  actor: ActorIdentity,
): Promise<{ period: FiscalPeriodDto }> {
  return apiFetch(`/api/periods/${encodeURIComponent(periodId)}`, actor, {
    method: "PATCH",
    body: JSON.stringify({ status, reason: `Period set to ${status} from shell` }),
  });
}

/** Financial statements; all-time without `periodId`, else scoped to that fiscal period. */
export async function fetchFinancialStatements<T>(
  actor: ActorIdentity,
  periodId?: string | null,
): Promise<T> {
  return apiFetch<T>(`/api/ledger/statements${periodQuery(periodId)}`, actor);
}

/** Statements for up to 12 fiscal periods, returned in the order requested. */
export async function fetchComparativeStatements<T>(
  periodIds: readonly string[],
  actor: ActorIdentity,
): Promise<T[]> {
  const ids = periodIds.map((id) => encodeURIComponent(id)).join(",");
  const res = await apiFetch<{ periods: T[] }>(
    `/api/ledger/statements/compare?periodIds=${ids}`,
    actor,
  );
  if (!Array.isArray(res.periods)) {
    throw new ApiError("INVALID_RESPONSE", "Expected { periods: [...] } from kernel", 200);
  }
  return res.periods;
}

export async function fetchOutboxEvents<T>(actor: ActorIdentity): Promise<T[]> {
  const res = await apiFetch<{ events: T[] }>("/api/outbox", actor);
  return res.events;
}

export async function dispatchOutboxApi(
  actor: ActorIdentity,
): Promise<{ dispatched: number; failed: number; scanned: number }> {
  return apiFetch("/api/outbox/dispatch", actor, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function reverseJournalEntryApi(
  entryId: string,
  reason: string,
  actor: ActorIdentity,
): Promise<{ originalEntryId: string }> {
  return apiFetch(`/api/ledger/entries/${encodeURIComponent(entryId)}/reverse`, actor, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function closePeriodApi(
  periodId: string,
  reason: string,
  actor: ActorIdentity,
): Promise<{ period: FiscalPeriodDto; closingEntryId?: string | null }> {
  return apiFetch(`/api/periods/${encodeURIComponent(periodId)}/close`, actor, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

/**
 * Runs every monthly scheduled transition (straight-line installments) for one fiscal period
 * as `actor`. With `dryRun`, reports what would post without writing anything.
 */
export async function runSchedules(
  periodId: string,
  dryRun: boolean,
  actor: ActorIdentity,
): Promise<ScheduleRunResultDto> {
  return apiFetch<ScheduleRunResultDto>("/api/schedules/run", actor, {
    method: "POST",
    body: JSON.stringify({ periodId, dryRun }),
  });
}
