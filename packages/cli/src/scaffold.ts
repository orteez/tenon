import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type ModuleManifest,
  type ModuleManifestInput,
  ModuleManifestSchema,
} from "@tenon/manifest-sdk";

const KEBAB_CASE_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PASCAL_CASE_RE = /^[A-Z][A-Za-z0-9]*$/;

export interface ScaffoldModuleOptions {
  targetDir: string;
  id: string;
  name: string;
  entityName: string;
  description?: string;
}

export interface ScaffoldModuleResult {
  files: string[];
  manifest: ModuleManifest;
}

function kebabToSnake(id: string): string {
  return id.replace(/-/g, "_");
}

function kebabToCamel(id: string): string {
  return id.replace(/-([a-z0-9])/g, (_match, ch: string) => ch.toUpperCase());
}

function kebabToScreamingSnake(id: string): string {
  return kebabToSnake(id).toUpperCase();
}

function buildReferencePrefix(id: string): string {
  const parts = id.split("-").filter((part) => part.length > 0);
  if (parts.length >= 2) {
    return parts
      .map((part) => part.charAt(0).toUpperCase())
      .join("")
      .slice(0, 4);
  }
  return id.replace(/-/g, "").slice(0, 3).toUpperCase();
}

function validateScaffoldOptions(options: ScaffoldModuleOptions): void {
  if (!options.targetDir || options.targetDir.trim().length === 0) {
    throw new Error("targetDir must be a non-empty directory path");
  }
  if (!KEBAB_CASE_RE.test(options.id)) {
    throw new Error(
      `Invalid module id "${options.id}": must be lowercase kebab-case (e.g. "expense-claims")`,
    );
  }
  if (!PASCAL_CASE_RE.test(options.entityName)) {
    throw new Error(
      `Invalid entityName "${options.entityName}": must be PascalCase (e.g. "ExpenseClaim")`,
    );
  }
  if (!options.name || options.name.trim().length === 0) {
    throw new Error("Module name must be a non-empty string");
  }
}

export function buildScaffoldManifest(options: {
  id: string;
  name: string;
  entityName: string;
  description?: string;
}): ModuleManifest {
  const { id, name, entityName } = options;
  const description =
    options.description && options.description.trim().length > 0
      ? options.description.trim()
      : `Manifest-driven ${name} lifecycle with approval workflow, RBAC enforcement, and balanced double-entry GL postings.`;
  const tableName = kebabToSnake(id);
  const refPrefix = buildReferencePrefix(id);

  const rawManifest: ModuleManifestInput = {
    id,
    name: name.trim(),
    version: "1.0.0",
    description,
    entityName,
    tableName,
    fields: [
      {
        name: "referenceNumber",
        label: "Reference Number",
        type: "string",
        required: true,
        surfaceHint: "monospace",
        placeholder: `${refPrefix}-2026-0001`,
      },
      {
        name: "counterpartyName",
        label: "Counterparty",
        type: "string",
        required: true,
        placeholder: "Acme Operations Partner",
      },
      {
        name: "department",
        label: "Department",
        type: "enum",
        required: true,
        defaultValue: "OPERATIONS",
        enumValues: ["OPERATIONS", "FINANCE", "ENGINEERING", "WAREHOUSE"],
        surfaceHint: "badge",
      },
      {
        name: "currency",
        label: "Currency",
        type: "enum",
        required: true,
        defaultValue: "USD",
        enumValues: ["USD"],
        surfaceHint: "badge",
      },
      {
        name: "effectiveDate",
        label: "Effective Date",
        type: "date",
        required: true,
      },
      {
        name: "totalAmountCents",
        label: "Total Amount",
        type: "money",
        required: true,
        readOnly: true,
        surfaceHint: "currency",
        computed: {
          kind: "line_sum",
          relation: "items",
          field: "lineTotalCents",
        },
      },
      {
        name: "notes",
        label: "Internal Notes",
        type: "text",
        required: false,
        surfaceHint: "multiline",
        placeholder: "Context, justification, or settlement instructions...",
      },
    ],
    relations: [
      {
        name: "items",
        label: `${entityName} Line Items`,
        kind: "line_items",
        lineFields: [
          {
            name: "code",
            label: "Code",
            type: "string",
            required: true,
          },
          {
            name: "description",
            label: "Description",
            type: "string",
            required: true,
          },
          {
            name: "quantity",
            label: "Qty",
            type: "integer",
            required: true,
            min: 1,
            defaultValue: 1,
          },
          {
            name: "unitAmountCents",
            label: "Unit Amount",
            type: "money",
            required: true,
            min: 1,
          },
          {
            name: "lineTotalCents",
            label: "Line Total",
            type: "money",
            required: true,
            readOnly: true,
            computed: {
              kind: "multiply",
              leftField: "quantity",
              rightField: "unitAmountCents",
            },
          },
        ],
      },
    ],
    roles: [
      {
        id: "preparer",
        label: "Preparer",
        permissions: ["read", "create", "update", "transition"],
      },
      {
        id: "approver",
        label: "Approver",
        permissions: ["read", "transition"],
      },
      {
        id: "accountant",
        label: "Accountant",
        permissions: ["read", "transition"],
      },
      {
        id: "controller",
        label: "Controller",
        permissions: ["read", "create", "update", "transition"],
      },
    ],
    chartOfAccounts: [
      {
        code: "1000",
        name: "Cash - Operating",
        type: "asset",
        normalBalance: "debit",
      },
      {
        code: "2150",
        name: "Accrued Liabilities",
        type: "liability",
        normalBalance: "credit",
      },
      {
        code: "5200",
        name: "Operating Expense",
        type: "expense",
        normalBalance: "debit",
      },
    ],
    states: [
      {
        id: "draft",
        label: "Draft",
        description: `Editable ${name} draft prior to approval submission.`,
        initial: true,
        terminal: false,
        tone: "neutral",
        editableFields: ["counterpartyName", "department", "effectiveDate", "notes"],
        editableRelations: ["items"],
      },
      {
        id: "pending_approval",
        label: "Pending Approval",
        description: "Locked for review by an authorized approver or controller.",
        initial: false,
        terminal: false,
        tone: "warning",
        editableFields: [],
        editableRelations: [],
      },
      {
        id: "approved",
        label: "Approved",
        description: "Approved and ready for general ledger recognition.",
        initial: false,
        terminal: false,
        tone: "info",
        editableFields: [],
        editableRelations: [],
      },
      {
        id: "posted",
        label: "Posted",
        description: "Expense recognized and accrued liability booked to the ledger.",
        initial: false,
        terminal: false,
        tone: "info",
        editableFields: [],
        editableRelations: [],
      },
      {
        id: "settled",
        label: "Settled",
        description: "Accrued liability cleared against operating cash.",
        initial: false,
        terminal: true,
        tone: "success",
        editableFields: [],
        editableRelations: [],
      },
      {
        id: "cancelled",
        label: "Cancelled",
        description: `${entityName} voided prior to general ledger posting.`,
        initial: false,
        terminal: true,
        tone: "danger",
        editableFields: [],
        editableRelations: [],
      },
    ],
    transitions: [
      {
        id: "submit",
        label: "Submit for Approval",
        description: "Lock draft line items and route for approval.",
        from: ["draft"],
        to: "pending_approval",
        allowedRoles: ["preparer", "controller"],
        tone: "primary",
        guards: [
          {
            type: "non_empty_lines",
            relation: "items",
            message: `${entityName} must contain at least one line item before submission.`,
          },
          {
            type: "field_positive",
            field: "totalAmountCents",
            message: `${entityName} total must be greater than $0.00.`,
          },
        ],
        ledgerHooks: [],
      },
      {
        id: "approve",
        label: "Approve",
        description: `Authorize ${entityName} for accounting recognition.`,
        from: ["pending_approval"],
        to: "approved",
        allowedRoles: ["approver", "controller"],
        tone: "success",
        requiresApprovalDiff: true,
        guards: [
          { type: "non_empty_lines", relation: "items" },
          { type: "field_positive", field: "totalAmountCents" },
        ],
        ledgerHooks: [],
      },
      {
        id: "reject",
        label: "Return to Draft",
        description: "Reject submission and return to draft with a reason.",
        from: ["pending_approval"],
        to: "draft",
        allowedRoles: ["approver", "controller"],
        tone: "warning",
        requiresReason: true,
        guards: [],
        ledgerHooks: [],
      },
      {
        id: "post",
        label: "Post to Ledger",
        description: "Recognize operating expense and accrue liability.",
        from: ["approved"],
        to: "posted",
        allowedRoles: ["accountant", "controller"],
        tone: "primary",
        guards: [
          { type: "non_empty_lines", relation: "items" },
          { type: "field_positive", field: "totalAmountCents" },
        ],
        ledgerHooks: [
          {
            id: "accrue_liability",
            descriptionTemplate: "Post {{referenceNumber}} ({{counterpartyName}})",
            entries: [
              {
                accountCode: "5200",
                side: "debit",
                amount: { kind: "field", field: "totalAmountCents" },
                memoTemplate: "Recognize expense for {{referenceNumber}}",
              },
              {
                accountCode: "2150",
                side: "credit",
                amount: { kind: "field", field: "totalAmountCents" },
                memoTemplate: "Accrue liability for {{referenceNumber}}",
              },
            ],
          },
        ],
      },
      {
        id: "settle",
        label: "Settle Payment",
        description: "Clear accrued liability out of operating cash.",
        from: ["posted"],
        to: "settled",
        allowedRoles: ["accountant", "controller"],
        tone: "success",
        guards: [{ type: "field_positive", field: "totalAmountCents" }],
        ledgerHooks: [
          {
            id: "settle_cash",
            descriptionTemplate: "Settle {{referenceNumber}} ({{counterpartyName}})",
            entries: [
              {
                accountCode: "2150",
                side: "debit",
                amount: { kind: "field", field: "totalAmountCents" },
                memoTemplate: "Clear accrued liability for {{referenceNumber}}",
              },
              {
                accountCode: "1000",
                side: "credit",
                amount: { kind: "field", field: "totalAmountCents" },
                memoTemplate: "Cash settlement to {{counterpartyName}}",
              },
            ],
          },
        ],
      },
      {
        id: "cancel",
        label: "Cancel",
        description: `Void ${entityName} before ledger posting.`,
        from: ["draft", "pending_approval", "approved"],
        to: "cancelled",
        allowedRoles: ["preparer", "approver", "controller"],
        tone: "danger",
        requiresReason: true,
        confirmMessage: `Voiding a ${entityName} is permanent and cannot be undone.`,
        guards: [],
        ledgerHooks: [],
      },
    ],
    surfaces: {
      web: {
        primitives: [
          "MetricStrip",
          "CollectionView",
          "RecordDetail",
          "StateActionBar",
          "LineItemEditor",
          "DiffApprovalCard",
          "AuditTimeline",
          "CaptureInput",
        ],
        collection: {
          title: name.trim(),
          subtitle: description,
          columns: [
            "referenceNumber",
            "counterpartyName",
            "department",
            "effectiveDate",
            "totalAmountCents",
            "state",
          ],
          searchableFields: ["referenceNumber", "counterpartyName", "department"],
          defaultSort: { field: "createdAt", direction: "desc" },
          metrics: [
            {
              id: "total_records",
              label: `Total ${name.trim()}`,
              aggregation: "count",
              format: "integer",
            },
            {
              id: "pending_approval_count",
              label: "Pending Approval",
              aggregation: "count",
              filterStates: ["pending_approval"],
              format: "integer",
            },
            {
              id: "open_accruals",
              label: "Posted Open Balance",
              aggregation: "sum",
              field: "totalAmountCents",
              filterStates: ["approved", "posted"],
              format: "money",
            },
            {
              id: "settled_total",
              label: "Settled Total",
              aggregation: "sum",
              field: "totalAmountCents",
              filterStates: ["settled"],
              format: "money",
            },
          ],
        },
        detail: {
          titleField: "referenceNumber",
          subtitleField: "counterpartyName",
          sections: [
            {
              id: "general_info",
              title: "General Information",
              fields: ["referenceNumber", "counterpartyName", "department"],
            },
            {
              id: "financial_terms",
              title: "Financial Terms",
              fields: ["effectiveDate", "currency", "totalAmountCents"],
            },
            {
              id: "memo",
              title: "Notes",
              fields: ["notes"],
            },
          ],
          lineItemRelation: "items",
          showAuditTimeline: true,
          showDiffApproval: true,
          showCaptureInput: true,
        },
      },
      desktop: {
        shortcuts: {
          "mod+n": "create_record",
          "mod+enter": "primary_transition",
        },
        hardwareBridges: ["barcode", "receipt_printer"],
        printable: true,
      },
      mobile: {
        offlineQueueableTransitions: ["submit"],
        captureModes: ["camera", "barcode", "signature"],
        cardFields: ["referenceNumber", "counterpartyName", "totalAmountCents", "effectiveDate"],
      },
    },
  };

  return ModuleManifestSchema.parse(rawManifest);
}

function renderPackageJson(id: string): string {
  const pkg = {
    name: `@tenon/module-${id}`,
    version: "0.1.0",
    private: true,
    type: "module",
    main: "./src/index.ts",
    types: "./src/index.ts",
    exports: {
      ".": "./src/index.ts",
    },
    dependencies: {
      "@tenon/manifest-sdk": "workspace:*",
    },
    devDependencies: {
      "@tenon/kernel": "workspace:*",
      "@tenon/sim-harness": "workspace:*",
    },
  };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

function renderManifestTs(manifest: ModuleManifest): string {
  const manifestExportName = `${kebabToCamel(manifest.id)}Manifest`;
  return [
    'import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";',
    "",
    `export const ${manifestExportName}: ModuleManifest = defineModule(${JSON.stringify(manifest, null, 2)});`,
    "",
  ].join("\n");
}

function renderSeedTs(manifest: ModuleManifest): string {
  const entityName = manifest.entityName;
  const upperSnake = kebabToScreamingSnake(manifest.id);
  const snake = kebabToSnake(manifest.id);
  const refPrefix = buildReferencePrefix(manifest.id);

  return `import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface ${entityName}Persona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const ${upperSnake}_PERSONAS: ${entityName}Persona[] = [
  {
    id: "actor_controller",
    name: "Elena Vance",
    title: "Controller (All Transitions)",
    roles: ["controller"],
  },
  {
    id: "actor_preparer",
    name: "Marcus Chen",
    title: "Preparer (Draft / Submit / Cancel)",
    roles: ["preparer"],
  },
  {
    id: "actor_approver",
    name: "Priya Patel",
    title: "Approver (Approve / Reject)",
    roles: ["approver"],
  },
  {
    id: "actor_accountant",
    name: "Sofia Alvarez",
    title: "Accountant (Post / Settle)",
    roles: ["accountant"],
  },
];

export interface ${entityName}SeedRecord {
  id: string;
  data: RecordData;
  lines: RecordLines;
  targetTransitions: Array<{
    transitionId: string;
    actorId: string;
    actorRoles: string[];
    reason?: string;
  }>;
}

export const ${upperSnake}_SEEDS: ${entityName}SeedRecord[] = [
  {
    id: "${snake}_seed_001",
    data: {
      referenceNumber: "${refPrefix}-2026-1001",
      counterpartyName: "Northstar Industrial Partners",
      department: "OPERATIONS",
      currency: "USD",
      effectiveDate: "2026-12-15",
      notes: "Completed lifecycle seed record with posted and settled GL entries.",
    },
    lines: {
      items: [
        {
          id: "li_1001_1",
          code: "ITEM-100",
          description: "Standard Operational Service Package",
          quantity: 4,
          unitAmountCents: 25000,
        },
        {
          id: "li_1001_2",
          code: "ITEM-200",
          description: "Compliance Verification Fee",
          quantity: 1,
          unitAmountCents: 15000,
        },
      ],
    },
    targetTransitions: [
      { transitionId: "submit", actorId: "actor_preparer", actorRoles: ["preparer"] },
      { transitionId: "approve", actorId: "actor_approver", actorRoles: ["approver"] },
      { transitionId: "post", actorId: "actor_accountant", actorRoles: ["accountant"] },
      { transitionId: "settle", actorId: "actor_accountant", actorRoles: ["accountant"] },
    ],
  },
  {
    id: "${snake}_seed_002",
    data: {
      referenceNumber: "${refPrefix}-2026-1002",
      counterpartyName: "Apex Precision Supply",
      department: "FINANCE",
      currency: "USD",
      effectiveDate: "2026-12-18",
      notes: "Draft seed record ready for line item editing or submission.",
    },
    lines: {
      items: [
        {
          id: "li_1002_1",
          code: "ITEM-300",
          description: "Quarterly Audit Support",
          quantity: 2,
          unitAmountCents: 40000,
        },
      ],
    },
    targetTransitions: [],
  },
];
`;
}

function renderIndexTs(manifest: ModuleManifest): string {
  const manifestExportName = `${kebabToCamel(manifest.id)}Manifest`;
  const upperSnake = kebabToScreamingSnake(manifest.id);
  const entityName = manifest.entityName;

  return `export { ${manifestExportName} } from "./manifest.js";
export {
  ${upperSnake}_PERSONAS,
  ${upperSnake}_SEEDS,
  type ${entityName}Persona,
  type ${entityName}SeedRecord,
} from "./seed.js";
`;
}

function renderInvariantsTestTs(manifest: ModuleManifest): string {
  const manifestExportName = `${kebabToCamel(manifest.id)}Manifest`;
  const refPrefix = buildReferencePrefix(manifest.id);

  return `import {
  type Actor,
  PeriodLockedError,
  RbacError,
  createRecord,
  executeTransition,
  getTrialBalance,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import {
  assertKernelInvariants,
  createSimEnvironment,
  runModuleFuzzSuite,
} from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";
import { ${manifestExportName} } from "./manifest.js";

const preparer: Actor = { id: "u_preparer", roles: ["preparer"] };
const approver: Actor = { id: "u_approver", roles: ["approver"] };
const accountant: Actor = { id: "u_accountant", roles: ["accountant"] };

describe("@tenon/module-${manifest.id} invariants", () => {
  it("completes full lifecycle with balanced double-entry GL postings", async () => {
    const env = await createSimEnvironment([${manifestExportName}]);
    try {
      const { record: draft } = await createRecord(
        env.db,
        ${manifestExportName},
        {
          data: {
            referenceNumber: "${refPrefix}-2026-9001",
            counterpartyName: "Acme Counterparty",
            department: "OPERATIONS",
            currency: "USD",
            effectiveDate: "2026-07-01",
            notes: "Lifecycle verification record",
          },
          lines: {
            items: [
              {
                code: "LINE-01",
                description: "Primary Line Item",
                quantity: 5,
                unitAmountCents: 12000,
              },
              {
                code: "LINE-02",
                description: "Secondary Line Item",
                quantity: 2,
                unitAmountCents: 7500,
              },
            ],
          },
        },
        preparer,
      );

      expect(draft.state).toBe("draft");
      expect(draft.data.totalAmountCents).toBe(75_000);

      await expect(
        executeTransition(env.db, ${manifestExportName}, {
          recordId: draft.id,
          transitionId: "approve",
          actor: preparer,
        }),
      ).rejects.toBeInstanceOf(RbacError);

      await executeTransition(env.db, ${manifestExportName}, {
        recordId: draft.id,
        transitionId: "submit",
        actor: preparer,
      });

      await executeTransition(env.db, ${manifestExportName}, {
        recordId: draft.id,
        transitionId: "approve",
        actor: approver,
      });

      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "locked", approver, "Close");
      await expect(
        executeTransition(env.db, ${manifestExportName}, {
          recordId: draft.id,
          transitionId: "post",
          actor: accountant,
          postingDate: new Date("2026-07-01T12:00:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PeriodLockedError);

      await setFiscalPeriodStatus(env.db, env.defaultPeriodId, "open", approver, "Reopen");

      const postRes = await executeTransition(env.db, ${manifestExportName}, {
        recordId: draft.id,
        transitionId: "post",
        actor: accountant,
        postingDate: new Date("2026-07-01T12:00:00.000Z"),
      });
      expect(postRes.journalEntries).toHaveLength(1);

      const settleRes = await executeTransition(env.db, ${manifestExportName}, {
        recordId: draft.id,
        transitionId: "settle",
        actor: accountant,
        postingDate: new Date("2026-07-05T12:00:00.000Z"),
      });
      expect(settleRes.record.state).toBe("settled");
      expect(settleRes.journalEntries).toHaveLength(1);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(75_000 * 2);
      expect(tb.totalCreditCents).toBe(75_000 * 2);

      const byCode = new Map(tb.accounts.map((a) => [a.code, a]));
      expect(byCode.get("5200")?.netBalanceCents).toBe(75_000);
      expect(byCode.get("2150")?.netBalanceCents).toBe(0);
      expect(byCode.get("1000")?.netBalanceCents).toBe(-75_000);

      const report = await assertKernelInvariants(env.db, [${manifestExportName}]);
      expect(report.journalEntryCount).toBe(2);
      expect(report.globalDebitCents).toBe(report.globalCreditCents);
    } finally {
      await env.close();
    }
  });

  it("passes stateful fast-check fuzz runs with strict invariant checks", async () => {
    const summary = await runModuleFuzzSuite(${manifestExportName}, {
      numRuns: 20,
      maxCommandsPerRun: 14,
      seed: 20261218,
    });

    expect(summary.runsExecuted).toBe(20);
    expect(summary.totalCommandsExecuted).toBeGreaterThan(80);
    expect(summary.rbacDenialsVerified).toBeGreaterThan(0);
  });
});
`;
}

/**
 * Generates an isolated, validated, ready-to-fuzz 5-file vertical Tenon module slice.
 */
export async function scaffoldModuleSlice(
  options: ScaffoldModuleOptions,
): Promise<ScaffoldModuleResult> {
  validateScaffoldOptions(options);

  const manifest = buildScaffoldManifest({
    id: options.id,
    name: options.name,
    entityName: options.entityName,
    description: options.description,
  });

  const resolvedTargetDir = path.resolve(options.targetDir);
  const srcDir = path.join(resolvedTargetDir, "src");
  await mkdir(srcDir, { recursive: true });

  const fileEntries: Array<{ filePath: string; content: string }> = [
    {
      filePath: path.join(resolvedTargetDir, "package.json"),
      content: renderPackageJson(manifest.id),
    },
    {
      filePath: path.join(srcDir, "manifest.ts"),
      content: renderManifestTs(manifest),
    },
    {
      filePath: path.join(srcDir, "seed.ts"),
      content: renderSeedTs(manifest),
    },
    {
      filePath: path.join(srcDir, "index.ts"),
      content: renderIndexTs(manifest),
    },
    {
      filePath: path.join(srcDir, `${manifest.id}.invariants.test.ts`),
      content: renderInvariantsTestTs(manifest),
    },
  ];

  for (const entry of fileEntries) {
    await writeFile(entry.filePath, entry.content, "utf8");
  }

  return {
    files: fileEntries.map((entry) => entry.filePath),
    manifest,
  };
}
