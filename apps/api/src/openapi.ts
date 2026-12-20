import type {
  FieldDefinition,
  LineFieldDefinition,
  ModuleManifest,
  RelationDefinition,
  TransitionDefinition,
} from "@tenon/manifest-sdk";

export interface OpenApiOptions {
  title?: string;
  version?: string;
  serverUrl?: string;
}

export interface OpenApiInfoObject {
  title: string;
  version: string;
  description?: string;
}

export interface OpenApiServerObject {
  url: string;
  description?: string;
}

export interface OpenApiReferenceObject {
  $ref: string;
}

export type OpenApiJsonPrimitive = string | number | boolean | null;

export interface OpenApiSchemaObject {
  $ref?: string;
  type?: string | string[];
  format?: string;
  description?: string;
  enum?: readonly OpenApiJsonPrimitive[];
  default?: OpenApiJsonPrimitive;
  readOnly?: boolean;
  minimum?: number;
  maxLength?: number;
  minLength?: number;
  minItems?: number;
  properties?: Record<string, OpenApiSchemaObject | OpenApiReferenceObject>;
  required?: string[];
  items?: OpenApiSchemaObject | OpenApiReferenceObject;
  additionalProperties?: boolean | OpenApiSchemaObject | OpenApiReferenceObject;
  example?: unknown;
}

export interface OpenApiParameterObject {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  description?: string;
  schema: OpenApiSchemaObject | OpenApiReferenceObject;
}

export interface OpenApiMediaTypeObject {
  schema: OpenApiSchemaObject | OpenApiReferenceObject;
}

export interface OpenApiRequestBodyObject {
  description?: string;
  required?: boolean;
  content: Record<string, OpenApiMediaTypeObject>;
}

export interface OpenApiResponseObject {
  description: string;
  content?: Record<string, OpenApiMediaTypeObject>;
}

export interface OpenApiOperationObject {
  operationId: string;
  summary: string;
  description?: string;
  tags?: string[];
  parameters?: Array<OpenApiParameterObject | OpenApiReferenceObject>;
  requestBody?: OpenApiRequestBodyObject;
  responses: Record<string, OpenApiResponseObject>;
}

export interface OpenApiPathItemObject {
  get?: OpenApiOperationObject;
  post?: OpenApiOperationObject;
  patch?: OpenApiOperationObject;
  put?: OpenApiOperationObject;
  delete?: OpenApiOperationObject;
}

export interface OpenApiTagObject {
  name: string;
  description?: string;
}

export interface OpenApiComponentsObject {
  schemas: Record<string, OpenApiSchemaObject>;
  parameters: Record<string, OpenApiParameterObject>;
}

export interface OpenApiDocument {
  openapi: "3.1.0";
  jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema";
  info: OpenApiInfoObject;
  servers: OpenApiServerObject[];
  tags: OpenApiTagObject[];
  paths: Record<string, OpenApiPathItemObject>;
  components: OpenApiComponentsObject;
}

const DEFAULT_TITLE = "Tenon ERP API";
const DEFAULT_VERSION = "0.5.0";
const DEFAULT_SERVER_URL = "http://localhost:3001";

function schemaRef(name: string): OpenApiReferenceObject {
  return { $ref: `#/components/schemas/${name}` };
}

function paramRef(name: string): OpenApiReferenceObject {
  return { $ref: `#/components/parameters/${name}` };
}

function jsonContent(schema: OpenApiSchemaObject | OpenApiReferenceObject): {
  "application/json": OpenApiMediaTypeObject;
} {
  return { "application/json": { schema } };
}

function errorResponses(): Record<string, OpenApiResponseObject> {
  return {
    "400": {
      description: "Validation error or malformed request payload",
      content: jsonContent(schemaRef("ErrorResponse")),
    },
    "403": {
      description: "Actor lacks required RBAC role permission",
      content: jsonContent(schemaRef("ErrorResponse")),
    },
    "404": {
      description: "Module or record not found",
      content: jsonContent(schemaRef("ErrorResponse")),
    },
    "409": {
      description: "Conflict, stale version, invalid state transition, or locked fiscal period",
      content: jsonContent(schemaRef("ErrorResponse")),
    },
    "500": {
      description: "Unexpected kernel error",
      content: jsonContent(schemaRef("ErrorResponse")),
    },
  };
}

function sanitizeSchemaKey(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, "");
  return cleaned.length > 0 ? cleaned : "ModuleEntity";
}

function toPascalCase(raw: string): string {
  return raw
    .split(/[^A-Za-z0-9]+/)
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      const first = segment.charAt(0).toUpperCase();
      return `${first}${segment.slice(1)}`;
    })
    .join("");
}

function toOperationSuffix(raw: string): string {
  const pascal = toPascalCase(raw);
  return pascal.length > 0 ? pascal : "Operation";
}

function mapFieldToSchema(field: FieldDefinition): OpenApiSchemaObject {
  const schema: OpenApiSchemaObject = {};

  switch (field.type) {
    case "string":
    case "text":
      schema.type = "string";
      break;
    case "integer":
      schema.type = "integer";
      break;
    case "money":
      schema.type = "integer";
      schema.description = field.description
        ? `${field.description} (integer cents)`
        : `${field.label} in integer cents`;
      break;
    case "boolean":
      schema.type = "boolean";
      break;
    case "date":
      schema.type = "string";
      schema.format = "date";
      break;
    case "datetime":
      schema.type = "string";
      schema.format = "date-time";
      break;
    case "enum":
      schema.type = "string";
      if (field.enumValues && field.enumValues.length > 0) {
        schema.enum = [...field.enumValues];
      }
      break;
    case "reference":
      schema.type = "string";
      schema.description = field.referenceTarget
        ? `${field.description ?? field.label} (references ${field.referenceTarget})`
        : (field.description ?? field.label);
      break;
  }

  if (schema.description === undefined) {
    schema.description = field.description ?? field.label;
  }

  if (field.defaultValue !== undefined) {
    schema.default = field.defaultValue;
  }

  if (field.readOnly || field.computed !== undefined) {
    schema.readOnly = true;
  }

  return schema;
}

function mapLineFieldToSchema(field: LineFieldDefinition): OpenApiSchemaObject {
  const schema: OpenApiSchemaObject = {};

  switch (field.type) {
    case "string":
      schema.type = "string";
      schema.description = field.label;
      break;
    case "integer":
      schema.type = "integer";
      schema.description = field.label;
      break;
    case "money":
      schema.type = "integer";
      schema.description = `${field.label} in integer cents`;
      break;
    case "enum":
      schema.type = "string";
      schema.description = field.label;
      if (field.enumValues && field.enumValues.length > 0) {
        schema.enum = [...field.enumValues];
      }
      break;
    case "boolean":
      schema.type = "boolean";
      schema.description = field.label;
      break;
  }

  if (field.min !== undefined) {
    schema.minimum = field.min;
  }

  if (field.defaultValue !== undefined) {
    schema.default = field.defaultValue;
  }

  if (field.readOnly || field.computed !== undefined) {
    schema.readOnly = true;
  }

  return schema;
}

function buildCoreParameters(): Record<string, OpenApiParameterObject> {
  return {
    ActorIdHeader: {
      name: "x-tenon-actor-id",
      in: "header",
      required: false,
      description: "Actor identifier used for RBAC checks and immutable audit trails.",
      schema: { type: "string" },
    },
    ActorRolesHeader: {
      name: "x-tenon-actor-roles",
      in: "header",
      required: false,
      description: "Comma-separated role identifiers granted to the calling actor.",
      schema: { type: "string" },
    },
    ActorNameHeader: {
      name: "x-tenon-actor-name",
      in: "header",
      required: false,
      description: "Optional human-readable display name for the calling actor.",
      schema: { type: "string" },
    },
    ModuleIdPath: {
      name: "moduleId",
      in: "path",
      required: true,
      description: "Registered module manifest identifier.",
      schema: { type: "string" },
    },
    RecordIdPath: {
      name: "recordId",
      in: "path",
      required: true,
      description: "Unique record identifier within the module.",
      schema: { type: "string" },
    },
    TransitionIdPath: {
      name: "transitionId",
      in: "path",
      required: true,
      description: "State-machine transition identifier declared on the module manifest.",
      schema: { type: "string" },
    },
    EntryIdPath: {
      name: "entryId",
      in: "path",
      required: true,
      description: "Immutable General Ledger journal entry identifier.",
      schema: { type: "string" },
    },
    AccountCodePath: {
      name: "accountCode",
      in: "path",
      required: true,
      description: "Chart of Accounts code (for example, 1000).",
      schema: { type: "string" },
    },
    PeriodIdPath: {
      name: "periodId",
      in: "path",
      required: true,
      description: "Fiscal period identifier (for example, 2026-12).",
      schema: { type: "string" },
    },
    StatementPeriodIdQuery: {
      name: "periodId",
      in: "query",
      required: false,
      description:
        "Fiscal period id; resolves the reporting window from the period's start/end dates. Cannot be combined with from/to. Unknown ids respond 404 RECORD_NOT_FOUND.",
      schema: { type: "string" },
    },
    StatementFromQuery: {
      name: "from",
      in: "query",
      required: false,
      description:
        "Inclusive window start as an ISO date (YYYY-MM-DD, start of day UTC) or datetime. Must be on or before `to` (400 otherwise).",
      schema: { type: "string" },
    },
    StatementToQuery: {
      name: "to",
      in: "query",
      required: false,
      description:
        "Inclusive window end as an ISO date (YYYY-MM-DD, end of day UTC) or datetime. Balances are cumulative as of this bound.",
      schema: { type: "string" },
    },
    StatementPeriodIdsQuery: {
      name: "periodIds",
      in: "query",
      required: true,
      description: "Comma-separated fiscal period ids to compare, in output order (1-12).",
      schema: { type: "string", minLength: 1 },
    },
  };
}

function statementPeriodParamRefs(): OpenApiReferenceObject[] {
  return [
    paramRef("StatementPeriodIdQuery"),
    paramRef("StatementFromQuery"),
    paramRef("StatementToQuery"),
  ];
}

function actorHeaderRefs(): OpenApiReferenceObject[] {
  return [paramRef("ActorIdHeader"), paramRef("ActorRolesHeader"), paramRef("ActorNameHeader")];
}

function buildCoreSchemas(): Record<string, OpenApiSchemaObject> {
  return {
    ErrorResponse: {
      type: "object",
      required: ["error"],
      properties: {
        error: {
          type: "object",
          required: ["code", "message"],
          properties: {
            code: { type: "string" },
            message: { type: "string" },
            details: { type: "object", additionalProperties: true },
          },
        },
      },
    },
    HealthResponse: {
      type: "object",
      required: ["ok", "modules"],
      properties: {
        ok: { type: "boolean" },
        modules: { type: "array", items: { type: "string" } },
      },
    },
    RuntimeModuleSummary: {
      type: "object",
      required: ["id", "name", "version", "entityName", "states", "transitions"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        version: { type: "string" },
        entityName: { type: "string" },
        states: { type: "array", items: { type: "string" } },
        transitions: { type: "array", items: { type: "string" } },
      },
    },
    RuntimeStatusResponse: {
      type: "object",
      required: [
        "ok",
        "service",
        "mode",
        "startedAt",
        "uptimeMs",
        "uptimeSeconds",
        "moduleCount",
        "moduleIds",
        "modules",
      ],
      properties: {
        ok: { type: "boolean" },
        service: { type: "string" },
        mode: { type: "string", enum: ["pglite", "postgres"] },
        startedAt: { type: "string", format: "date-time" },
        uptimeMs: { type: "integer", minimum: 0 },
        uptimeSeconds: { type: "number", minimum: 0 },
        moduleCount: { type: "integer", minimum: 0 },
        moduleIds: { type: "array", items: { type: "string" } },
        modules: { type: "array", items: schemaRef("RuntimeModuleSummary") },
      },
    },
    ModuleManifestSummary: {
      type: "object",
      description: "Declared Tenon module manifest definition.",
      required: [
        "id",
        "name",
        "version",
        "entityName",
        "tableName",
        "fields",
        "states",
        "transitions",
      ],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        version: { type: "string" },
        description: { type: "string" },
        entityName: { type: "string" },
        tableName: { type: "string" },
        fields: { type: "array", items: { type: "object", additionalProperties: true } },
        relations: { type: "array", items: { type: "object", additionalProperties: true } },
        states: { type: "array", items: { type: "object", additionalProperties: true } },
        transitions: { type: "array", items: { type: "object", additionalProperties: true } },
        roles: { type: "array", items: { type: "object", additionalProperties: true } },
        chartOfAccounts: { type: "array", items: { type: "object", additionalProperties: true } },
        surfaces: { type: "object", additionalProperties: true },
      },
    },
    ModuleRecord: {
      type: "object",
      required: ["id", "moduleId", "state", "version", "data", "createdAt", "updatedAt"],
      properties: {
        id: { type: "string" },
        moduleId: { type: "string" },
        state: { type: "string" },
        version: { type: "integer", minimum: 1 },
        data: { type: "object", additionalProperties: true },
        lines: {
          type: "object",
          additionalProperties: {
            type: "array",
            items: { type: "object", additionalProperties: true },
          },
        },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
      },
    },
    CreateRecordRequest: {
      type: "object",
      required: ["data"],
      properties: {
        id: { type: "string", minLength: 1 },
        data: { type: "object", additionalProperties: true },
        lines: {
          type: "object",
          additionalProperties: {
            type: "array",
            items: { type: "object", additionalProperties: true },
          },
        },
      },
    },
    UpdateRecordRequest: {
      type: "object",
      properties: {
        data: { type: "object", additionalProperties: true },
        lines: {
          type: "object",
          additionalProperties: {
            type: "array",
            items: { type: "object", additionalProperties: true },
          },
        },
        expectedVersion: { type: "integer", minimum: 1 },
      },
    },
    TransitionRequest: {
      type: "object",
      properties: {
        reason: { type: "string" },
        postingDate: { type: "string", format: "date-time" },
        expectedVersion: { type: "integer", minimum: 1 },
        idempotencyKey: { type: "string", minLength: 1 },
      },
    },
    AuditLogEntry: {
      type: "object",
      required: ["id", "action", "actorId", "createdAt"],
      properties: {
        id: { type: "string" },
        moduleId: { type: ["string", "null"] },
        recordId: { type: ["string", "null"] },
        action: { type: "string" },
        actorId: { type: "string" },
        actorName: { type: ["string", "null"] },
        reason: { type: ["string", "null"] },
        fromState: { type: ["string", "null"] },
        toState: { type: ["string", "null"] },
        diff: { type: ["object", "null"], additionalProperties: true },
        createdAt: { type: "string", format: "date-time" },
      },
    },
    JournalLine: {
      type: "object",
      required: ["accountCode", "side", "amountCents"],
      properties: {
        id: { type: "string" },
        entryId: { type: "string" },
        accountCode: { type: "string" },
        side: { type: "string", enum: ["debit", "credit"] },
        amountCents: { type: "integer", minimum: 0 },
        memo: { type: ["string", "null"] },
      },
    },
    JournalEntry: {
      type: "object",
      required: ["id", "description", "postingDate", "lines"],
      properties: {
        id: { type: "string" },
        moduleId: { type: ["string", "null"] },
        recordId: { type: ["string", "null"] },
        hookId: { type: ["string", "null"] },
        description: { type: "string" },
        postingDate: { type: "string", format: "date-time" },
        periodId: { type: ["string", "null"] },
        reversedEntryId: { type: ["string", "null"] },
        lines: { type: "array", items: schemaRef("JournalLine") },
        createdAt: { type: "string", format: "date-time" },
      },
    },
    OutboxEvent: {
      type: "object",
      required: ["id", "eventType", "status", "payload", "createdAt"],
      properties: {
        id: { type: "string" },
        eventType: { type: "string" },
        status: { type: "string", enum: ["pending", "dispatched", "failed"] },
        attempts: { type: "integer", minimum: 0 },
        payload: { type: "object", additionalProperties: true },
        lastError: { type: ["string", "null"] },
        createdAt: { type: "string", format: "date-time" },
        dispatchedAt: { type: ["string", "null"], format: "date-time" },
      },
    },
    TransitionResponse: {
      type: "object",
      required: ["record", "auditLog", "journalEntries", "outboxEvent"],
      properties: {
        record: schemaRef("ModuleRecord"),
        auditLog: schemaRef("AuditLogEntry"),
        journalEntries: { type: "array", items: schemaRef("JournalEntry") },
        outboxEvent: schemaRef("OutboxEvent"),
      },
    },
    RecordDetailResponse: {
      type: "object",
      required: ["record", "auditLogs", "journalEntries"],
      properties: {
        record: schemaRef("ModuleRecord"),
        auditLogs: { type: "array", items: schemaRef("AuditLogEntry") },
        journalEntries: { type: "array", items: schemaRef("JournalEntry") },
      },
    },
    TrialBalanceAccount: {
      type: "object",
      required: [
        "code",
        "name",
        "type",
        "normalBalance",
        "debitCents",
        "creditCents",
        "netBalanceCents",
      ],
      properties: {
        code: { type: "string" },
        name: { type: "string" },
        type: { type: "string", enum: ["asset", "liability", "equity", "revenue", "expense"] },
        normalBalance: { type: "string", enum: ["debit", "credit"] },
        debitCents: { type: "integer" },
        creditCents: { type: "integer" },
        netBalanceCents: { type: "integer" },
      },
    },
    TrialBalanceLine: {
      type: "object",
      required: [
        "accountCode",
        "accountName",
        "accountType",
        "debitCents",
        "creditCents",
        "balanceCents",
        "normalBalance",
        "isContra",
      ],
      properties: {
        accountCode: { type: "string" },
        accountName: { type: "string" },
        accountType: {
          type: "string",
          enum: ["asset", "liability", "equity", "revenue", "expense"],
        },
        debitCents: { type: "integer", description: "Sum of all debit postings." },
        creditCents: { type: "integer", description: "Sum of all credit postings." },
        balanceCents: {
          type: "integer",
          description:
            "Normal-balance signed balance: debit-normal = debits - credits; credit-normal = credits - debits.",
        },
        normalBalance: { type: "string", enum: ["debit", "credit"] },
        isContra: {
          type: "boolean",
          description:
            "True when normalBalance is opposite to the account type's natural side (e.g. accumulated depreciation); a positive balance reduces the type's total.",
        },
      },
    },
    TrialBalance: {
      type: "object",
      required: [
        "lines",
        "totalDebitCents",
        "totalCreditCents",
        "isBalanced",
        "generatedAt",
        "accounts",
      ],
      properties: {
        lines: {
          type: "array",
          description: "Accounts with any postings, sorted by accountCode ascending.",
          items: schemaRef("TrialBalanceLine"),
        },
        totalDebitCents: { type: "integer" },
        totalCreditCents: { type: "integer" },
        isBalanced: { type: "boolean" },
        generatedAt: { type: "string", format: "date-time" },
        accounts: {
          type: "array",
          description:
            "Deprecated legacy view of every Chart of Accounts entry, including zero-activity accounts. Prefer lines.",
          items: schemaRef("TrialBalanceAccount"),
        },
      },
    },
    AccountLedgerEntry: {
      type: "object",
      required: [
        "journalEntryId",
        "postedAt",
        "memo",
        "moduleId",
        "recordId",
        "debitCents",
        "creditCents",
        "runningBalanceCents",
        "reversedEntryId",
      ],
      properties: {
        journalEntryId: { type: "string" },
        postedAt: { type: "string", format: "date-time" },
        memo: { type: ["string", "null"] },
        moduleId: { type: ["string", "null"] },
        recordId: { type: ["string", "null"] },
        debitCents: { type: "integer" },
        creditCents: { type: "integer" },
        runningBalanceCents: {
          type: "integer",
          description: "Normal-balance signed running balance in chronological order.",
        },
        reversedEntryId: { type: ["string", "null"] },
      },
    },
    AccountLedger: {
      type: "object",
      required: ["accountCode", "accountName", "accountType", "entries", "endingBalanceCents"],
      properties: {
        accountCode: { type: "string" },
        accountName: { type: "string" },
        accountType: {
          type: "string",
          enum: ["asset", "liability", "equity", "revenue", "expense"],
        },
        entries: {
          type: "array",
          description: "Chronological ascending (postedAt, then journalEntryId).",
          items: schemaRef("AccountLedgerEntry"),
        },
        endingBalanceCents: { type: "integer" },
      },
    },
    StatementAccountLine: {
      type: "object",
      required: [
        "code",
        "name",
        "type",
        "normalBalance",
        "debitCents",
        "creditCents",
        "balanceCents",
      ],
      properties: {
        code: { type: "string" },
        name: { type: "string" },
        type: { type: "string", enum: ["asset", "liability", "equity", "revenue", "expense"] },
        normalBalance: { type: "string", enum: ["debit", "credit"] },
        debitCents: { type: "integer" },
        creditCents: { type: "integer" },
        balanceCents: { type: "integer" },
      },
    },
    IncomeStatement: {
      type: "object",
      required: [
        "revenueAccounts",
        "expenseAccounts",
        "totalRevenueCents",
        "totalExpenseCents",
        "netIncomeCents",
      ],
      properties: {
        revenueAccounts: { type: "array", items: schemaRef("StatementAccountLine") },
        expenseAccounts: { type: "array", items: schemaRef("StatementAccountLine") },
        totalRevenueCents: { type: "integer" },
        totalExpenseCents: { type: "integer" },
        netIncomeCents: { type: "integer" },
      },
    },
    BalanceSheet: {
      type: "object",
      required: [
        "assetAccounts",
        "liabilityAccounts",
        "equityAccounts",
        "totalAssetsCents",
        "totalLiabilitiesCents",
        "totalEquityCents",
        "retainedEarningsCents",
        "totalLiabilitiesAndEquityCents",
        "equationHolds",
      ],
      properties: {
        assetAccounts: { type: "array", items: schemaRef("StatementAccountLine") },
        liabilityAccounts: { type: "array", items: schemaRef("StatementAccountLine") },
        equityAccounts: { type: "array", items: schemaRef("StatementAccountLine") },
        totalAssetsCents: { type: "integer" },
        totalLiabilitiesCents: { type: "integer" },
        totalEquityCents: { type: "integer" },
        retainedEarningsCents: { type: "integer" },
        totalLiabilitiesAndEquityCents: { type: "integer" },
        equationHolds: { type: "boolean" },
      },
    },
    CashFlowCategory: {
      type: "string",
      enum: ["operating", "investing", "financing"],
    },
    CashFlowLineItem: {
      type: "object",
      required: [
        "entryId",
        "postingDate",
        "moduleId",
        "recordId",
        "transitionId",
        "description",
        "counterAccountCode",
        "counterAccountName",
        "category",
        "amountCents",
      ],
      properties: {
        entryId: { type: "string" },
        postingDate: { type: "string", format: "date-time" },
        moduleId: { type: "string" },
        recordId: { type: "string" },
        transitionId: { type: "string" },
        description: { type: "string" },
        counterAccountCode: { type: "string" },
        counterAccountName: { type: "string" },
        category: schemaRef("CashFlowCategory"),
        amountCents: { type: "integer" },
      },
    },
    CashFlowStatement: {
      type: "object",
      required: [
        "cashAccountCode",
        "operatingActivities",
        "investingActivities",
        "financingActivities",
        "netOperatingCents",
        "netInvestingCents",
        "netFinancingCents",
        "netCashChangeCents",
        "beginningCashCents",
        "endingCashCents",
        "balanceSheetCashCents",
        "reconcilesWithBalanceSheet",
      ],
      properties: {
        cashAccountCode: { type: "string" },
        operatingActivities: { type: "array", items: schemaRef("CashFlowLineItem") },
        investingActivities: { type: "array", items: schemaRef("CashFlowLineItem") },
        financingActivities: { type: "array", items: schemaRef("CashFlowLineItem") },
        netOperatingCents: { type: "integer" },
        netInvestingCents: { type: "integer" },
        netFinancingCents: { type: "integer" },
        netCashChangeCents: { type: "integer" },
        beginningCashCents: {
          type: "integer",
          description: "Cash balance before the window start (0 for all-time windows).",
        },
        endingCashCents: {
          type: "integer",
          description: "beginningCashCents + netCashChangeCents.",
        },
        balanceSheetCashCents: {
          type: "integer",
          description: "Balance Sheet cash as of the window end.",
        },
        reconcilesWithBalanceSheet: { type: "boolean" },
      },
    },
    StatementPeriod: {
      type: "object",
      description: "Resolved reporting window for a set of financial statements.",
      required: ["periodId", "label", "from", "to"],
      properties: {
        periodId: { type: ["string", "null"] },
        label: {
          type: "string",
          description: 'Fiscal period name, "All time", or "YYYY-MM-DD – YYYY-MM-DD".',
        },
        from: { type: ["string", "null"], format: "date-time" },
        to: { type: ["string", "null"], format: "date-time" },
      },
    },
    FinancialStatements: {
      type: "object",
      required: [
        "asOf",
        "period",
        "incomeStatement",
        "balanceSheet",
        "cashFlowStatement",
        "trialBalance",
      ],
      properties: {
        asOf: {
          type: "string",
          format: "date-time",
          description: "Balance sheet date: the window end, or generation time for all time.",
        },
        period: schemaRef("StatementPeriod"),
        incomeStatement: schemaRef("IncomeStatement"),
        balanceSheet: schemaRef("BalanceSheet"),
        cashFlowStatement: schemaRef("CashFlowStatement"),
        trialBalance: schemaRef("TrialBalance"),
      },
    },
    ComparativeFinancialStatements: {
      type: "object",
      required: ["periods"],
      properties: {
        periods: { type: "array", items: schemaRef("FinancialStatements") },
      },
    },
    ReverseEntryRequest: {
      type: "object",
      required: ["reason"],
      properties: {
        reason: { type: "string", minLength: 1 },
        postingDate: { type: "string", format: "date-time" },
      },
    },
    ReverseEntryResponse: {
      type: "object",
      required: ["originalEntryId", "reversingEntry", "auditLog", "outboxEvent"],
      properties: {
        originalEntryId: { type: "string" },
        reversingEntry: schemaRef("JournalEntry"),
        auditLog: schemaRef("AuditLogEntry"),
        outboxEvent: schemaRef("OutboxEvent"),
      },
    },
    DispatchOutboxRequest: {
      type: "object",
      properties: {
        batchSize: { type: "integer", minimum: 1 },
      },
    },
    DispatchOutboxResponse: {
      type: "object",
      required: ["dispatched", "failed", "scanned"],
      properties: {
        dispatched: { type: "integer", minimum: 0 },
        failed: { type: "integer", minimum: 0 },
        scanned: { type: "integer", minimum: 0 },
      },
    },
    FiscalPeriod: {
      type: "object",
      required: ["id", "status"],
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: ["open", "locked", "closed"] },
        closedAt: { type: ["string", "null"], format: "date-time" },
        closedBy: { type: ["string", "null"] },
        reason: { type: ["string", "null"] },
      },
    },
    UpdatePeriodRequest: {
      type: "object",
      required: ["status"],
      properties: {
        status: { type: "string", enum: ["open", "locked", "closed"] },
        reason: { type: "string" },
      },
    },
    ClosePeriodRequest: {
      type: "object",
      properties: {
        reason: { type: "string" },
      },
    },
    ClosePeriodResponse: {
      type: "object",
      required: ["period", "closingEntry", "auditLog", "outboxEvent"],
      properties: {
        period: schemaRef("FiscalPeriod"),
        closingEntry: {
          type: ["object", "null"],
          properties: {
            id: { type: "string" },
            description: { type: "string" },
            postingDate: { type: "string", format: "date-time" },
            lines: { type: "array", items: schemaRef("JournalLine") },
          },
        },
        auditLog: schemaRef("AuditLogEntry"),
        outboxEvent: schemaRef("OutboxEvent"),
      },
    },
    // --- Scheduled transitions (straight-line installments) ---
    RunSchedulesRequest: {
      type: "object",
      required: ["periodId"],
      properties: {
        periodId: { type: "string", minLength: 1 },
        dryRun: { type: "boolean", default: false },
      },
    },
    ScheduledRunItem: {
      type: "object",
      required: [
        "moduleId",
        "recordId",
        "transitionId",
        "journalEntryId",
        "amountCents",
        "completed",
      ],
      properties: {
        moduleId: { type: "string" },
        recordId: { type: "string" },
        transitionId: { type: "string" },
        journalEntryId: { type: ["string", "null"] },
        amountCents: { type: "integer", minimum: 0 },
        completed: { type: "boolean" },
      },
    },
    ScheduledRunSkip: {
      type: "object",
      required: ["moduleId", "recordId", "transitionId", "reason"],
      properties: {
        moduleId: { type: "string" },
        recordId: { type: "string" },
        transitionId: { type: "string" },
        reason: {
          type: "string",
          enum: [
            "already_posted_for_period",
            "schedule_complete",
            "not_started",
            "period_locked",
            "forbidden",
            "error",
          ],
        },
        message: { type: "string" },
      },
    },
    ScheduledRunResult: {
      type: "object",
      required: ["periodId", "dryRun", "executed", "skipped"],
      properties: {
        periodId: { type: "string" },
        dryRun: { type: "boolean" },
        executed: { type: "array", items: schemaRef("ScheduledRunItem") },
        skipped: { type: "array", items: schemaRef("ScheduledRunSkip") },
      },
    },
  };
}

function buildCorePaths(): Record<string, OpenApiPathItemObject> {
  return {
    "/api/health": {
      get: {
        operationId: "getHealth",
        summary: "Health check",
        tags: ["System"],
        responses: {
          "200": {
            description: "Kernel health status and loaded module IDs",
            content: jsonContent(schemaRef("HealthResponse")),
          },
        },
      },
    },
    "/api/runtime": {
      get: {
        operationId: "getRuntimeStatus",
        summary: "Runtime status and loaded module summaries",
        tags: ["System"],
        responses: {
          "200": {
            description: "Active database mode, uptime, and module summaries",
            content: jsonContent(schemaRef("RuntimeStatusResponse")),
          },
        },
      },
    },
    "/api/openapi.json": {
      get: {
        operationId: "getOpenApiSpec",
        summary: "OpenAPI 3.1.0 specification",
        tags: ["System"],
        responses: {
          "200": {
            description: "Dynamically generated OpenAPI 3.1.0 JSON document",
            content: jsonContent({ type: "object", additionalProperties: true }),
          },
        },
      },
    },
    "/api/modules": {
      get: {
        operationId: "listModules",
        summary: "List registered module manifests",
        tags: ["Modules"],
        responses: {
          "200": {
            description: "All registered ModuleManifest definitions",
            content: jsonContent({
              type: "object",
              required: ["modules"],
              properties: {
                modules: { type: "array", items: schemaRef("ModuleManifestSummary") },
              },
            }),
          },
        },
      },
    },
    "/api/modules/{moduleId}/records": {
      get: {
        operationId: "listModuleRecords",
        summary: "List records for a module",
        tags: ["Modules"],
        parameters: [paramRef("ModuleIdPath"), ...actorHeaderRefs()],
        responses: {
          "200": {
            description: "Records visible to the calling actor",
            content: jsonContent({
              type: "object",
              required: ["records"],
              properties: {
                records: { type: "array", items: schemaRef("ModuleRecord") },
              },
            }),
          },
          ...errorResponses(),
        },
      },
      post: {
        operationId: "createModuleRecord",
        summary: "Create a record in a module",
        tags: ["Modules"],
        parameters: [paramRef("ModuleIdPath"), ...actorHeaderRefs()],
        requestBody: {
          required: true,
          content: jsonContent(schemaRef("CreateRecordRequest")),
        },
        responses: {
          "201": {
            description: "Created module record",
            content: jsonContent(schemaRef("ModuleRecord")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/modules/{moduleId}/records/{recordId}": {
      get: {
        operationId: "getModuleRecord",
        summary: "Get record detail with audit logs and journal entries",
        tags: ["Modules"],
        parameters: [paramRef("ModuleIdPath"), paramRef("RecordIdPath")],
        responses: {
          "200": {
            description: "Record snapshot, audit history, and linked journal entries",
            content: jsonContent(schemaRef("RecordDetailResponse")),
          },
          ...errorResponses(),
        },
      },
      patch: {
        operationId: "updateModuleRecord",
        summary: "Update editable fields or line items on a record",
        tags: ["Modules"],
        parameters: [paramRef("ModuleIdPath"), paramRef("RecordIdPath"), ...actorHeaderRefs()],
        requestBody: {
          required: true,
          content: jsonContent(schemaRef("UpdateRecordRequest")),
        },
        responses: {
          "200": {
            description: "Updated module record",
            content: jsonContent(schemaRef("ModuleRecord")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/modules/{moduleId}/records/{recordId}/transitions/{transitionId}": {
      post: {
        operationId: "executeModuleTransition",
        summary: "Execute a state-machine transition on a record",
        tags: ["Modules"],
        parameters: [
          paramRef("ModuleIdPath"),
          paramRef("RecordIdPath"),
          paramRef("TransitionIdPath"),
          ...actorHeaderRefs(),
        ],
        requestBody: {
          required: false,
          content: jsonContent(schemaRef("TransitionRequest")),
        },
        responses: {
          "200": {
            description: "Updated record with atomic audit log, ledger entries, and outbox event",
            content: jsonContent(schemaRef("TransitionResponse")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/ledger/trial-balance": {
      get: {
        operationId: "getTrialBalance",
        summary: "Get live trial balance",
        description:
          "Per-account debit/credit totals. With periodId or to, the trial balance is cumulative as of the window end.",
        tags: ["Ledger"],
        parameters: statementPeriodParamRefs(),
        responses: {
          "200": {
            description: "Aggregated debit/credit totals per General Ledger account",
            content: jsonContent(schemaRef("TrialBalance")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/ledger/accounts/{accountCode}/entries": {
      get: {
        operationId: "getAccountLedger",
        summary: "Get account ledger detail",
        description:
          "Returns every journal entry posted to the account in chronological order with a normal-balance signed running balance. Responds 404 ACCOUNT_NOT_FOUND for unknown account codes.",
        tags: ["Ledger"],
        parameters: [paramRef("AccountCodePath")],
        responses: {
          "200": {
            description: "Chronological account ledger with running and ending balances",
            content: jsonContent(schemaRef("AccountLedger")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/ledger/statements": {
      get: {
        operationId: "getFinancialStatements",
        summary: "Get three-statement financial report",
        description:
          "Returns live Income Statement, Balance Sheet, and Direct-Method Cash Flow Statement derived from the immutable General Ledger. With periodId or from/to, the Income Statement and Cash Flow cover entries posted within the window (period-end closing entries excluded from the P&L) while the Balance Sheet is cumulative as of the window end.",
        tags: ["Ledger"],
        parameters: statementPeriodParamRefs(),
        responses: {
          "200": {
            description: "Financial statements with accounting equation and cash reconciliation",
            content: jsonContent(schemaRef("FinancialStatements")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/ledger/statements/compare": {
      get: {
        operationId: "getComparativeFinancialStatements",
        summary: "Compare financial statements across fiscal periods",
        description:
          "Returns one FinancialStatements per requested fiscal period, in request order, from a single ledger snapshot. At most 12 periods; unknown ids respond 404.",
        tags: ["Ledger"],
        parameters: [paramRef("StatementPeriodIdsQuery")],
        responses: {
          "200": {
            description: "Period-scoped financial statements, one per requested period",
            content: jsonContent(schemaRef("ComparativeFinancialStatements")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/ledger/cash-flow": {
      get: {
        operationId: "getCashFlowStatement",
        summary: "Get direct-method cash flow statement",
        description:
          "Classifies net cash journal entries into operating, investing (15xx fixed assets), and financing (equity, 24xx long-term debt) activities and reconciles ending cash against the Balance Sheet.",
        tags: ["Ledger"],
        parameters: [
          {
            name: "account",
            in: "query",
            required: false,
            description: "Cash account code to analyze (defaults to 1000).",
            schema: { type: "string", default: "1000" },
          },
          ...statementPeriodParamRefs(),
        ],
        responses: {
          "200": {
            description: "Direct-method statement of cash flows",
            content: jsonContent(schemaRef("CashFlowStatement")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/ledger/entries": {
      get: {
        operationId: "listJournalEntries",
        summary: "List journal entries",
        tags: ["Ledger"],
        responses: {
          "200": {
            description: "Immutable journal entries and balanced lines",
            content: jsonContent({
              type: "object",
              required: ["entries"],
              properties: {
                entries: { type: "array", items: schemaRef("JournalEntry") },
              },
            }),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/ledger/entries/{entryId}/reverse": {
      post: {
        operationId: "reverseJournalEntry",
        summary: "Create an immutable reversing journal entry",
        tags: ["Ledger"],
        parameters: [paramRef("EntryIdPath"), ...actorHeaderRefs()],
        requestBody: {
          required: true,
          content: jsonContent(schemaRef("ReverseEntryRequest")),
        },
        responses: {
          "201": {
            description: "Mirrored reversing entry, audit log, and outbox event",
            content: jsonContent(schemaRef("ReverseEntryResponse")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/outbox": {
      get: {
        operationId: "listOutboxEvents",
        summary: "List transactional outbox events",
        tags: ["Outbox"],
        parameters: [
          {
            name: "status",
            in: "query",
            required: false,
            description: "Optional outbox delivery status filter.",
            schema: { type: "string", enum: ["pending", "dispatched", "failed"] },
          },
          {
            name: "limit",
            in: "query",
            required: false,
            description: "Maximum number of outbox events to return.",
            schema: { type: "integer", minimum: 1 },
          },
        ],
        responses: {
          "200": {
            description: "Transactional outbox events ordered newest first",
            content: jsonContent({
              type: "object",
              required: ["events"],
              properties: {
                events: { type: "array", items: schemaRef("OutboxEvent") },
              },
            }),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/outbox/dispatch": {
      post: {
        operationId: "dispatchOutboxEvents",
        summary: "Dispatch pending transactional outbox events",
        tags: ["Outbox"],
        requestBody: {
          required: false,
          content: jsonContent(schemaRef("DispatchOutboxRequest")),
        },
        responses: {
          "200": {
            description: "Dispatch summary counts",
            content: jsonContent(schemaRef("DispatchOutboxResponse")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/periods": {
      get: {
        operationId: "listFiscalPeriods",
        summary: "List fiscal periods",
        tags: ["Periods"],
        responses: {
          "200": {
            description: "Fiscal periods and lock/close status",
            content: jsonContent({
              type: "object",
              required: ["periods"],
              properties: {
                periods: { type: "array", items: schemaRef("FiscalPeriod") },
              },
            }),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/periods/{periodId}": {
      patch: {
        operationId: "updateFiscalPeriodStatus",
        summary: "Update fiscal period status",
        description: "Locks or opens a fiscal period. Closed fiscal periods cannot be reopened.",
        tags: ["Periods"],
        parameters: [paramRef("PeriodIdPath"), ...actorHeaderRefs()],
        requestBody: {
          required: true,
          content: jsonContent(schemaRef("UpdatePeriodRequest")),
        },
        responses: {
          "200": {
            description: "Updated fiscal period record",
            content: jsonContent({
              type: "object",
              required: ["period"],
              properties: {
                period: schemaRef("FiscalPeriod"),
              },
            }),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/periods/{periodId}/close": {
      post: {
        operationId: "closeFiscalPeriod",
        summary: "Permanently close a fiscal period",
        description:
          "Posts a balanced closing entry zeroing revenue and expense balances into Retained Earnings (3100) and seals the period as closed.",
        tags: ["Periods"],
        parameters: [paramRef("PeriodIdPath"), ...actorHeaderRefs()],
        requestBody: {
          required: false,
          content: jsonContent(schemaRef("ClosePeriodRequest")),
        },
        responses: {
          "200": {
            description: "Sealed period, optional closing entry, audit log, and outbox event",
            content: jsonContent(schemaRef("ClosePeriodResponse")),
          },
          ...errorResponses(),
        },
      },
    },
    "/api/schedules/run": {
      post: {
        operationId: "runScheduledTransitions",
        summary: "Run scheduled (straight-line) transitions for a fiscal period",
        description:
          "Posts one installment of every scheduled transition for each record in a source state, dated at the period end. Idempotent per record, transition, and period; RBAC denials, locked periods, unstarted and completed schedules are reported as skips. `dryRun` computes amounts without writing.",
        tags: ["Schedules"],
        parameters: [...actorHeaderRefs()],
        requestBody: {
          required: true,
          content: jsonContent(schemaRef("RunSchedulesRequest")),
        },
        responses: {
          "200": {
            description: "Executed installments and skipped records",
            content: jsonContent(schemaRef("ScheduledRunResult")),
          },
          ...errorResponses(),
        },
      },
    },
  };
}

function buildTransitionDescription(transition: TransitionDefinition): string {
  const parts: string[] = [];
  if (transition.description) {
    parts.push(transition.description);
  }
  parts.push(`From: ${transition.from.join(", ")} -> ${transition.to}.`);
  parts.push(`Allowed roles: ${transition.allowedRoles.join(", ")}.`);

  if (transition.requiresReason) {
    parts.push("Requires a reason in the request payload.");
  }
  if (transition.requiresApprovalDiff) {
    parts.push("Requires approval diff review.");
  }
  if (transition.guards.length > 0) {
    parts.push(`Guards: ${transition.guards.map((g) => g.type).join(", ")}.`);
  }
  if (transition.ledgerHooks.length > 0) {
    const accounts = [
      ...new Set(
        transition.ledgerHooks.flatMap((hook) => hook.entries.map((entry) => entry.accountCode)),
      ),
    ];
    parts.push(
      `Posts ${transition.ledgerHooks.length} balanced ledger hook(s) touching accounts ${accounts.join(", ")}.`,
    );
  }
  return parts.join(" ");
}

function buildLineItemSchemaName(entityKey: string, relation: RelationDefinition): string {
  return `${entityKey}${toPascalCase(relation.name)}LineItem`;
}

function registerModuleSchemasAndPaths(
  manifest: ModuleManifest,
  schemas: Record<string, OpenApiSchemaObject>,
  paths: Record<string, OpenApiPathItemObject>,
  tags: OpenApiTagObject[],
): void {
  const entityKey = sanitizeSchemaKey(manifest.entityName);
  const tagName = `Module: ${manifest.name}`;
  tags.push({
    name: tagName,
    description: manifest.description,
  });

  const stateSchemaName = `${entityKey}State`;
  schemas[stateSchemaName] = {
    type: "string",
    description: `Workflow states for ${manifest.name}.`,
    enum: manifest.states.map((state) => state.id),
  };

  const transitionIdSchemaName = `${entityKey}TransitionId`;
  schemas[transitionIdSchemaName] = {
    type: "string",
    description: `Available workflow transitions for ${manifest.name}.`,
    enum: manifest.transitions.map((transition) => transition.id),
  };

  const dataProperties: Record<string, OpenApiSchemaObject | OpenApiReferenceObject> = {};
  const dataRequired: string[] = [];
  for (const field of manifest.fields) {
    dataProperties[field.name] = mapFieldToSchema(field);
    if (field.required) {
      dataRequired.push(field.name);
    }
  }

  const dataSchemaName = `${entityKey}Data`;
  schemas[dataSchemaName] = {
    type: "object",
    description: `Field payload schema for ${manifest.entityName} records.`,
    properties: dataProperties,
    ...(dataRequired.length > 0 ? { required: dataRequired } : {}),
    additionalProperties: false,
  };

  const lineItemRelations = manifest.relations.filter(
    (rel) => rel.kind === "line_items" && rel.lineFields !== undefined && rel.lineFields.length > 0,
  );
  const linesProperties: Record<string, OpenApiSchemaObject | OpenApiReferenceObject> = {};
  for (const relation of lineItemRelations) {
    const lineItemSchemaName = buildLineItemSchemaName(entityKey, relation);
    const lfProps: Record<string, OpenApiSchemaObject | OpenApiReferenceObject> = {};
    const lfRequired: string[] = [];
    for (const lineField of relation.lineFields ?? []) {
      lfProps[lineField.name] = mapLineFieldToSchema(lineField);
      if (lineField.required) {
        lfRequired.push(lineField.name);
      }
    }
    schemas[lineItemSchemaName] = {
      type: "object",
      description: `${relation.label} line item schema for ${manifest.entityName}.`,
      properties: lfProps,
      ...(lfRequired.length > 0 ? { required: lfRequired } : {}),
      additionalProperties: false,
    };
    linesProperties[relation.name] = {
      type: "array",
      items: schemaRef(lineItemSchemaName),
    };
  }

  const linesSchemaName = `${entityKey}Lines`;
  if (lineItemRelations.length > 0) {
    schemas[linesSchemaName] = {
      type: "object",
      description: `Line-item relation collections for ${manifest.entityName}.`,
      properties: linesProperties,
      additionalProperties: false,
    };
  }

  const recordSchemaName = `${entityKey}Record`;
  schemas[recordSchemaName] = {
    type: "object",
    description: `Full ${manifest.entityName} record snapshot stored in table "${manifest.tableName}".`,
    required: ["id", "moduleId", "state", "version", "data", "createdAt", "updatedAt"],
    properties: {
      id: { type: "string" },
      moduleId: { type: "string", enum: [manifest.id] },
      state: schemaRef(stateSchemaName),
      version: { type: "integer", minimum: 1 },
      data: schemaRef(dataSchemaName),
      ...(lineItemRelations.length > 0 ? { lines: schemaRef(linesSchemaName) } : {}),
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  };

  const createRequestName = `Create${entityKey}Request`;
  schemas[createRequestName] = {
    type: "object",
    required: ["data"],
    properties: {
      id: { type: "string", minLength: 1 },
      data: schemaRef(dataSchemaName),
      ...(lineItemRelations.length > 0 ? { lines: schemaRef(linesSchemaName) } : {}),
    },
  };

  const updateRequestName = `Update${entityKey}Request`;
  schemas[updateRequestName] = {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: dataProperties,
        additionalProperties: false,
      },
      ...(lineItemRelations.length > 0 ? { lines: schemaRef(linesSchemaName) } : {}),
      expectedVersion: { type: "integer", minimum: 1 },
    },
  };

  const opModuleSuffix = toOperationSuffix(manifest.id);
  const collectionPath = `/api/modules/${manifest.id}/records`;
  paths[collectionPath] = {
    get: {
      operationId: `list${opModuleSuffix}Records`,
      summary: `List ${manifest.name} records`,
      tags: [tagName],
      parameters: actorHeaderRefs(),
      responses: {
        "200": {
          description: `List of ${manifest.entityName} records`,
          content: jsonContent({
            type: "object",
            required: ["records"],
            properties: {
              records: { type: "array", items: schemaRef(recordSchemaName) },
            },
          }),
        },
        ...errorResponses(),
      },
    },
    post: {
      operationId: `create${opModuleSuffix}Record`,
      summary: `Create a ${manifest.entityName} record`,
      tags: [tagName],
      parameters: actorHeaderRefs(),
      requestBody: {
        required: true,
        content: jsonContent(schemaRef(createRequestName)),
      },
      responses: {
        "201": {
          description: `Created ${manifest.entityName} record`,
          content: jsonContent(schemaRef(recordSchemaName)),
        },
        ...errorResponses(),
      },
    },
  };

  const recordPath = `/api/modules/${manifest.id}/records/{recordId}`;
  paths[recordPath] = {
    get: {
      operationId: `get${opModuleSuffix}Record`,
      summary: `Get ${manifest.entityName} record detail`,
      tags: [tagName],
      parameters: [paramRef("RecordIdPath")],
      responses: {
        "200": {
          description: `${manifest.entityName} record, audit logs, and linked journal entries`,
          content: jsonContent({
            type: "object",
            required: ["record", "auditLogs", "journalEntries"],
            properties: {
              record: schemaRef(recordSchemaName),
              auditLogs: { type: "array", items: schemaRef("AuditLogEntry") },
              journalEntries: { type: "array", items: schemaRef("JournalEntry") },
            },
          }),
        },
        ...errorResponses(),
      },
    },
    patch: {
      operationId: `update${opModuleSuffix}Record`,
      summary: `Update a ${manifest.entityName} record`,
      tags: [tagName],
      parameters: [paramRef("RecordIdPath"), ...actorHeaderRefs()],
      requestBody: {
        required: true,
        content: jsonContent(schemaRef(updateRequestName)),
      },
      responses: {
        "200": {
          description: `Updated ${manifest.entityName} record`,
          content: jsonContent(schemaRef(recordSchemaName)),
        },
        ...errorResponses(),
      },
    },
  };

  for (const transition of manifest.transitions) {
    const transitionPath = `/api/modules/${manifest.id}/records/{recordId}/transitions/${transition.id}`;
    paths[transitionPath] = {
      post: {
        operationId: `transition${opModuleSuffix}${toOperationSuffix(transition.id)}`,
        summary: `${manifest.entityName}: ${transition.label}`,
        description: buildTransitionDescription(transition),
        tags: [tagName],
        parameters: [paramRef("RecordIdPath"), ...actorHeaderRefs()],
        requestBody: {
          required: transition.requiresReason,
          content: jsonContent(
            transition.requiresReason
              ? {
                  type: "object",
                  required: ["reason"],
                  properties: {
                    reason: { type: "string", minLength: 1 },
                    postingDate: { type: "string", format: "date-time" },
                    expectedVersion: { type: "integer", minimum: 1 },
                    idempotencyKey: { type: "string", minLength: 1 },
                  },
                }
              : schemaRef("TransitionRequest"),
          ),
        },
        responses: {
          "200": {
            description: `Transitioned ${manifest.entityName} record to "${transition.to}"`,
            content: jsonContent({
              type: "object",
              required: ["record", "auditLog", "journalEntries", "outboxEvent"],
              properties: {
                record: schemaRef(recordSchemaName),
                auditLog: schemaRef("AuditLogEntry"),
                journalEntries: { type: "array", items: schemaRef("JournalEntry") },
                outboxEvent: schemaRef("OutboxEvent"),
              },
            }),
          },
          ...errorResponses(),
        },
      },
    };
  }
}

/**
 * Generates an OpenAPI 3.1.0 specification dynamically from the kernel HTTP
 * routes and the active Tenon `ModuleManifest[]` registry.
 */
export function generateOpenApiSpec(
  manifests: readonly ModuleManifest[],
  opts?: OpenApiOptions,
): OpenApiDocument {
  const schemas = buildCoreSchemas();
  const parameters = buildCoreParameters();
  const paths = buildCorePaths();
  const tags: OpenApiTagObject[] = [
    { name: "System", description: "Runtime health, status, and OpenAPI schema endpoints." },
    { name: "Modules", description: "Generic manifest-driven module record endpoints." },
    { name: "Ledger", description: "Immutable double-entry General Ledger and reporting API." },
    { name: "Outbox", description: "Transactional outbox inspection and dispatch API." },
    { name: "Periods", description: "Fiscal period locking and permanent close endpoints." },
    { name: "Schedules", description: "Scheduled multi-period straight-line transitions." },
  ];

  for (const manifest of manifests) {
    registerModuleSchemasAndPaths(manifest, schemas, paths, tags);
  }

  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    info: {
      title: opts?.title ?? DEFAULT_TITLE,
      version: opts?.version ?? DEFAULT_VERSION,
      description:
        "Manifest-driven OpenAPI 3.1.0 specification for Tenon ERP kernel routes and registered vertical modules.",
    },
    servers: [{ url: opts?.serverUrl ?? DEFAULT_SERVER_URL }],
    tags,
    paths,
    components: {
      schemas,
      parameters,
    },
  };
}
