import {
  type FieldDefinition,
  type ModuleManifest,
  type RecordData,
  getTransitionDefinition,
} from "@tenon/manifest-sdk";
import type { IntentStore, OfflineIntentRow, OfflineIntentStatus } from "./sqlite-store.js";

export type MobileCaptureMode = "camera" | "barcode" | "voice" | "signature";

export interface MobileSurfaceConfig {
  offlineQueueableTransitions: readonly string[];
  captureModes: readonly MobileCaptureMode[];
  cardFields: readonly string[];
}

export interface MobileCardFieldProjection {
  name: string;
  label: string;
  type: FieldDefinition["type"];
  surfaceHint: FieldDefinition["surfaceHint"];
  value: unknown;
}

export class OfflineNotAllowedError extends Error {
  public readonly code = "OFFLINE_NOT_ALLOWED";
  public readonly moduleId: string;
  public readonly transitionId: string;
  public readonly allowedTransitions: readonly string[];

  constructor(moduleId: string, transitionId: string, allowedTransitions: readonly string[]) {
    const allowedText = allowedTransitions.length > 0 ? allowedTransitions.join(", ") : "none";
    super(
      `Transition "${transitionId}" on module "${moduleId}" is not allowed in the mobile offline queue (allowed: [${allowedText}])`,
    );
    this.name = "OfflineNotAllowedError";
    this.moduleId = moduleId;
    this.transitionId = transitionId;
    this.allowedTransitions = [...allowedTransitions];
  }
}

export interface EnqueueTransitionInput {
  recordId: string;
  transitionId: string;
  actorId: string;
  actorName?: string;
  actorRoles: readonly string[];
  reason?: string;
  postingDate?: string;
  expectedVersion?: number;
  idempotencyKey?: string;
  capturePayload?: Record<string, unknown>;
}

export interface TransportRequestInit {
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export interface TransportResponseLike {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

/**
 * Minimal HTTP transport compatible with both `fetch` and Hono's `app.request`.
 */
export type QueueTransport = (
  path: string,
  init: TransportRequestInit,
) => TransportResponseLike | Promise<TransportResponseLike>;

export interface FlushQueueOptions {
  baseUrl?: string;
  /**
   * Include previously deferred intents (e.g. `423 PERIOD_LOCKED`) in this flush pass.
   * Defaults to `true` so reopened fiscal periods sync automatically on the next flush.
   */
  includeDeferred?: boolean;
}

export interface FlushQueueResult {
  processed: number;
  synced: OfflineIntentRow[];
  deferred: OfflineIntentRow[];
  rejected: OfflineIntentRow[];
  pending: OfflineIntentRow[];
}

export interface OfflineIntentQueueOptions {
  store: IntentStore;
  now?: () => Date;
  idGenerator?: () => string;
}

interface ParsedKernelError {
  code: string | null;
  message: string | null;
}

function defaultUuid(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const byte6 = bytes[6] ?? 0;
  const byte8 = bytes[8] ?? 0;
  bytes[6] = (byte6 & 0x0f) | 0x40;
  bytes[8] = (byte8 & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function parseKernelErrorBody(rawBody: string): ParsedKernelError {
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) {
    return { code: null, message: null };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) {
      return { code: null, message: trimmed };
    }
    const errField = (parsed as Record<string, unknown>).error;
    if (typeof errField !== "object" || errField === null) {
      return { code: null, message: null };
    }
    const errRecord = errField as Record<string, unknown>;
    const code = typeof errRecord.code === "string" ? errRecord.code : null;
    const message = typeof errRecord.message === "string" ? errRecord.message : null;
    return { code, message };
  } catch {
    return { code: null, message: trimmed };
  }
}

function normalizeBaseUrl(baseUrl?: string): string {
  if (!baseUrl) {
    return "";
  }
  return baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
}

/**
 * Extracts normalized mobile surface configuration strictly from `manifest.surfaces.mobile`.
 */
export function getMobileSurfaceConfig(manifest: ModuleManifest): MobileSurfaceConfig {
  const mobile = manifest.surfaces.mobile;
  return {
    offlineQueueableTransitions: mobile?.offlineQueueableTransitions ?? [],
    captureModes: mobile?.captureModes ?? [],
    cardFields: mobile?.cardFields ?? [],
  };
}

/**
 * Checks whether a transition is both declared on the manifest and explicitly allowed
 * by `manifest.surfaces.mobile.offlineQueueableTransitions`.
 */
export function isTransitionOfflineQueueable(
  manifest: ModuleManifest,
  transitionId: string,
): boolean {
  const allowed = manifest.surfaces.mobile?.offlineQueueableTransitions ?? [];
  if (!allowed.includes(transitionId)) {
    return false;
  }
  return getTransitionDefinition(manifest, transitionId) !== undefined;
}

/**
 * Projects a record's fields strictly according to `manifest.surfaces.mobile.cardFields`
 * for immutable mobile list cards with zero module-specific logic.
 */
export function projectMobileCardFields(
  manifest: ModuleManifest,
  recordData: RecordData,
): MobileCardFieldProjection[] {
  const cardFields = manifest.surfaces.mobile?.cardFields ?? [];
  const fieldMap = new Map(manifest.fields.map((field) => [field.name, field]));
  const projections: MobileCardFieldProjection[] = [];

  for (const fieldName of cardFields) {
    const def = fieldMap.get(fieldName);
    if (!def) {
      continue;
    }
    projections.push({
      name: def.name,
      label: def.label,
      type: def.type,
      surfaceHint: def.surfaceHint,
      value: recordData[def.name],
    });
  }

  return projections;
}

/**
 * Manifest-driven Offline Intent Queue for the immutable `@tenon/mobile` shell.
 * Enforces `manifest.surfaces.mobile.offlineQueueableTransitions` locally and replays
 * queued transition intents FIFO with `idempotencyKey` and actor headers.
 */
export class OfflineIntentQueue {
  private readonly store: IntentStore;
  private readonly now: () => Date;
  private readonly idGenerator: () => string;

  constructor(options: OfflineIntentQueueOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? defaultUuid;
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async enqueueTransition(
    manifest: ModuleManifest,
    input: EnqueueTransitionInput,
  ): Promise<OfflineIntentRow> {
    const allowedTransitions = manifest.surfaces.mobile?.offlineQueueableTransitions ?? [];
    if (!isTransitionOfflineQueueable(manifest, input.transitionId)) {
      throw new OfflineNotAllowedError(manifest.id, input.transitionId, allowedTransitions);
    }

    if (input.recordId.trim().length === 0) {
      throw new Error("Offline transition intent requires a non-empty recordId");
    }
    if (input.actorId.trim().length === 0) {
      throw new Error("Offline transition intent requires a non-empty actorId");
    }

    if (input.idempotencyKey !== undefined) {
      const existing = await this.store.getByIdempotencyKey(input.idempotencyKey);
      if (existing) {
        return existing;
      }
    }

    const timestamp = this.now().toISOString();
    const idempotencyKey = input.idempotencyKey ?? `mob_${this.idGenerator()}`;
    const row: OfflineIntentRow = {
      id: `intent_${this.idGenerator()}`,
      idempotencyKey,
      moduleId: manifest.id,
      recordId: input.recordId,
      transitionId: input.transitionId,
      actorId: input.actorId,
      actorName: input.actorName ?? null,
      actorRoles: [...input.actorRoles],
      reason: input.reason ?? null,
      postingDate: input.postingDate ?? null,
      expectedVersion: input.expectedVersion ?? null,
      capturePayload: input.capturePayload ? { ...input.capturePayload } : null,
      status: "pending",
      retryable: true,
      attempts: 0,
      httpStatus: null,
      errorCode: null,
      errorMessage: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncedAt: null,
    };

    return this.store.insert(row);
  }

  async flushQueue(
    transport: QueueTransport,
    options: FlushQueueOptions = {},
  ): Promise<FlushQueueResult> {
    const baseUrl = normalizeBaseUrl(options.baseUrl);
    const includeDeferred = options.includeDeferred ?? true;
    const targetStatuses: OfflineIntentStatus[] = includeDeferred
      ? ["pending", "deferred"]
      : ["pending"];

    const queued = await this.store.listByStatus(targetStatuses);
    const result: FlushQueueResult = {
      processed: 0,
      synced: [],
      deferred: [],
      rejected: [],
      pending: [],
    };

    for (const intent of queued) {
      result.processed += 1;
      const path = `${baseUrl}/api/modules/${encodeURIComponent(intent.moduleId)}/records/${encodeURIComponent(intent.recordId)}/transitions/${encodeURIComponent(intent.transitionId)}`;

      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-tenon-actor-id": intent.actorId,
        "x-tenon-actor-roles": intent.actorRoles.join(","),
        "x-idempotency-key": intent.idempotencyKey,
      };
      if (intent.actorName !== null && intent.actorName.length > 0) {
        headers["x-tenon-actor-name"] = intent.actorName;
      }

      const payload: Record<string, unknown> = {
        idempotencyKey: intent.idempotencyKey,
      };
      if (intent.reason !== null) {
        payload.reason = intent.reason;
      }
      if (intent.postingDate !== null) {
        payload.postingDate = intent.postingDate;
      }
      if (intent.expectedVersion !== null) {
        payload.expectedVersion = intent.expectedVersion;
      }

      let response: TransportResponseLike;
      try {
        response = await transport(path, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Network request failed";
        const updated = await this.store.update(intent.id, {
          status: "pending",
          retryable: true,
          attempts: intent.attempts + 1,
          httpStatus: null,
          errorCode: "NETWORK_ERROR",
          errorMessage: message,
          updatedAt: this.now().toISOString(),
        });
        result.pending.push(updated);
        continue;
      }

      const nowIso = this.now().toISOString();
      const rawBody = await response.text();
      const parsedError = parseKernelErrorBody(rawBody);

      if (response.status >= 200 && response.status < 300) {
        const updated = await this.store.update(intent.id, {
          status: "synced",
          retryable: false,
          attempts: intent.attempts + 1,
          httpStatus: response.status,
          errorCode: null,
          errorMessage: null,
          updatedAt: nowIso,
          syncedAt: nowIso,
        });
        result.synced.push(updated);
        continue;
      }

      // 423 PERIOD_LOCKED: defer without infinite retrying so reopened periods can replay cleanly
      if (response.status === 423 || parsedError.code === "PERIOD_LOCKED") {
        const updated = await this.store.update(intent.id, {
          status: "deferred",
          retryable: true,
          attempts: intent.attempts + 1,
          httpStatus: response.status,
          errorCode: parsedError.code ?? "PERIOD_LOCKED",
          errorMessage: parsedError.message ?? "Fiscal period is locked",
          updatedAt: nowIso,
        });
        result.deferred.push(updated);
        continue;
      }

      // Transient HTTP errors (5xx, 408 timeout, 429 rate-limit) stay pending for retry
      if (response.status >= 500 || response.status === 408 || response.status === 429) {
        const updated = await this.store.update(intent.id, {
          status: "pending",
          retryable: true,
          attempts: intent.attempts + 1,
          httpStatus: response.status,
          errorCode: parsedError.code ?? `HTTP_${response.status}`,
          errorMessage: parsedError.message ?? `Transient server error (HTTP ${response.status})`,
          updatedAt: nowIso,
        });
        result.pending.push(updated);
        continue;
      }

      // Deterministic 4xx kernel rejections (403 RBAC_DENIED, 409 INVALID_STATE_TRANSITION,
      // 422 GUARD_VIOLATION, 404 RECORD_NOT_FOUND, 400 VALIDATION_ERROR) are terminal rejections
      const updated = await this.store.update(intent.id, {
        status: "rejected",
        retryable: false,
        attempts: intent.attempts + 1,
        httpStatus: response.status,
        errorCode: parsedError.code ?? `HTTP_${response.status}`,
        errorMessage:
          parsedError.message ?? `Kernel rejected offline intent (HTTP ${response.status})`,
        updatedAt: nowIso,
      });
      result.rejected.push(updated);
    }

    return result;
  }

  async listIntents(statuses?: readonly OfflineIntentStatus[]): Promise<OfflineIntentRow[]> {
    if (!statuses) {
      return this.store.listAll();
    }
    return this.store.listByStatus(statuses);
  }

  async getIntent(id: string): Promise<OfflineIntentRow | null> {
    return this.store.getById(id);
  }

  async pruneSynced(): Promise<number> {
    return this.store.deleteSynced();
  }
}

export function createOfflineIntentQueue(options: OfflineIntentQueueOptions): OfflineIntentQueue {
  return new OfflineIntentQueue(options);
}
