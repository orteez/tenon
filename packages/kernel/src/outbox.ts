import { asc, desc, eq } from "drizzle-orm";
import type { KernelExecutor } from "./db.js";
import { type OutboxEventRow, type OutboxEventStatus, outboxEvents } from "./schema.js";

export interface PgBossLike {
  send(
    queue: string,
    data: Record<string, unknown>,
    options?: { singletonKey?: string; retryLimit?: number },
  ): Promise<string | null>;
}

export interface ListOutboxEventsFilter {
  status?: OutboxEventStatus;
  limit?: number;
}

export interface DispatchOutboxOptions {
  batchSize?: number;
}

export interface DispatchOutboxResult {
  dispatched: number;
  failed: number;
  scanned: number;
}

const DEFAULT_BATCH_SIZE = 50;
const MAX_DISPATCH_ATTEMPTS = 5;

/**
 * Lists transactional outbox events, newest first, with optional status and limit filters.
 */
export async function listOutboxEvents(
  db: KernelExecutor,
  filter?: ListOutboxEventsFilter,
): Promise<OutboxEventRow[]> {
  const baseQuery = filter?.status
    ? db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.status, filter.status))
        .orderBy(desc(outboxEvents.createdAt))
    : db.select().from(outboxEvents).orderBy(desc(outboxEvents.createdAt));

  if (filter?.limit !== undefined) {
    return baseQuery.limit(filter.limit);
  }
  return baseQuery;
}

/**
 * Polls pending outbox events in FIFO order and dispatches each to a pg-boss compatible queue.
 * Marks events "dispatched" on success, or increments `attempts` and records `lastError`
 * (transitioning to "failed" once `attempts >= 5`).
 */
export async function dispatchPendingOutboxEvents(
  db: KernelExecutor,
  boss: PgBossLike,
  options?: DispatchOutboxOptions,
): Promise<DispatchOutboxResult> {
  const batchSize = options?.batchSize ?? DEFAULT_BATCH_SIZE;
  const pending = await db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.status, "pending"))
    .orderBy(asc(outboxEvents.createdAt))
    .limit(batchSize);

  let dispatched = 0;
  let failed = 0;

  for (const event of pending) {
    try {
      await boss.send(event.topic, event.payload, {
        singletonKey: event.idempotencyKey,
        retryLimit: MAX_DISPATCH_ATTEMPTS,
      });

      await db
        .update(outboxEvents)
        .set({
          status: "dispatched",
          attempts: event.attempts + 1,
          dispatchedAt: new Date(),
          lastError: null,
        })
        .where(eq(outboxEvents.id, event.id));

      dispatched += 1;
    } catch (err) {
      const nextAttempts = event.attempts + 1;
      const nextStatus: OutboxEventStatus =
        nextAttempts >= MAX_DISPATCH_ATTEMPTS ? "failed" : "pending";
      const errorMessage = err instanceof Error ? err.message : String(err);

      await db
        .update(outboxEvents)
        .set({
          status: nextStatus,
          attempts: nextAttempts,
          lastError: errorMessage,
        })
        .where(eq(outboxEvents.id, event.id));

      failed += 1;
    }
  }

  return {
    dispatched,
    failed,
    scanned: pending.length,
  };
}

export interface InMemoryBossMessage {
  queue: string;
  data: Record<string, unknown>;
  singletonKey?: string;
}

export interface InMemoryPgBoss {
  boss: PgBossLike;
  sent: InMemoryBossMessage[];
}

/**
 * Creates a lightweight, audited in-memory PgBossLike sink suitable for
 * development servers and deterministic invariant tests.
 */
export function createInMemoryPgBoss(): InMemoryPgBoss {
  const sent: InMemoryBossMessage[] = [];
  let seq = 0;

  const boss: PgBossLike = {
    async send(queue, data, options) {
      seq += 1;
      const record: InMemoryBossMessage = {
        queue,
        data,
        ...(options?.singletonKey !== undefined ? { singletonKey: options.singletonKey } : {}),
      };
      sent.push(record);
      return `mem_job_${seq}`;
    },
  };

  return { boss, sent };
}
