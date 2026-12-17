import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import type { kernelSchema } from "./schema.js";

export type KernelSchema = typeof kernelSchema;
export type KernelSchemaRelations = ExtractTablesWithRelations<KernelSchema>;

export type KernelDatabase = PgDatabase<PgQueryResultHKT, KernelSchema, KernelSchemaRelations>;
export type KernelTransaction = PgTransaction<
  PgQueryResultHKT,
  KernelSchema,
  KernelSchemaRelations
>;
export type KernelExecutor = KernelDatabase | KernelTransaction;
