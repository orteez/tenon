import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";

export const inventoryAdjustmentsManifest: ModuleManifest = defineModule({
  id: "inventory-adjustments",
  name: "Inventory Adjustments",
  version: "1.0.0",
  description:
    "Warehouse cycle-count, damage, and shrinkage write-off workflow with dual-control audit review and automated Inventory / Variance Expense double-entry GL posting.",
  entityName: "InventoryAdjustment",
  tableName: "inventory_adjustments",

  fields: [
    {
      name: "adjustmentNumber",
      label: "Adjustment Number",
      type: "string",
      required: true,
      surfaceHint: "monospace",
      placeholder: "ADJ-2026-0001",
    },
    {
      name: "warehouseCode",
      label: "Warehouse",
      type: "enum",
      required: true,
      defaultValue: "WH_WEST",
      enumValues: ["WH_WEST", "WH_CENTRAL", "WH_EAST"],
      surfaceHint: "badge",
    },
    {
      name: "reasonCategory",
      label: "Reason Category",
      type: "enum",
      required: true,
      defaultValue: "CYCLE_COUNT_SHRINKAGE",
      enumValues: ["CYCLE_COUNT_SHRINKAGE", "DAMAGED_GOODS", "OBSOLESCENCE", "QA_SCRAP"],
      surfaceHint: "badge",
    },
    {
      name: "adjustmentDate",
      label: "Adjustment Date",
      type: "date",
      required: true,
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
      name: "totalValueCents",
      label: "Total Write-Off Value",
      type: "money",
      required: true,
      readOnly: true,
      surfaceHint: "currency",
      computed: {
        kind: "line_sum",
        relation: "items",
        field: "lineValueCents",
      },
    },
    {
      name: "notes",
      label: "Audit & Count Notes",
      type: "text",
      required: false,
      surfaceHint: "multiline",
      placeholder: "Cycle-count bin sheet reference, QA disposition tag, or damage details...",
    },
  ],

  relations: [
    {
      name: "items",
      label: "Adjustment Line Items",
      kind: "line_items",
      lineFields: [
        {
          name: "sku",
          label: "SKU",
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
          name: "quantityRemoved",
          label: "Qty Removed",
          type: "integer",
          required: true,
          min: 1,
          defaultValue: 1,
        },
        {
          name: "unitCostCents",
          label: "Unit Cost",
          type: "money",
          required: true,
          min: 1,
        },
        {
          name: "lineValueCents",
          label: "Line Value",
          type: "money",
          required: true,
          readOnly: true,
          computed: {
            kind: "multiply",
            leftField: "quantityRemoved",
            rightField: "unitCostCents",
          },
        },
      ],
    },
  ],

  roles: [
    {
      id: "warehouse",
      label: "Warehouse Specialist",
      permissions: ["read", "create", "update", "transition"],
    },
    {
      id: "inventory_auditor",
      label: "Inventory Auditor",
      permissions: ["read", "transition"],
    },
    {
      id: "finance_manager",
      label: "Finance Manager",
      permissions: ["read", "create", "update", "transition"],
    },
  ],

  chartOfAccounts: [
    {
      code: "1300",
      name: "Inventory - Raw & Finished Goods",
      type: "asset",
      normalBalance: "debit",
    },
    {
      code: "5200",
      name: "Inventory Shrinkage & Variance Expense",
      type: "expense",
      normalBalance: "debit",
    },
  ],

  states: [
    {
      id: "draft",
      label: "Draft",
      description: "Editable warehouse count variance draft prior to audit review.",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: ["warehouseCode", "reasonCategory", "adjustmentDate", "notes"],
      editableRelations: ["items"],
    },
    {
      id: "pending_review",
      label: "Pending Review",
      description: "Locked for verification by an inventory auditor or finance manager.",
      initial: false,
      terminal: false,
      tone: "warning",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "posted",
      label: "Posted",
      description:
        "Inventory write-off approved and posted to GL (DR Shrinkage Expense / CR Inventory).",
      initial: false,
      terminal: true,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "rejected",
      label: "Rejected",
      description: "Inventory adjustment rejected and closed without GL impact.",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],

  transitions: [
    {
      id: "submit_review",
      label: "Submit for Review",
      description: "Lock counted write-off line items and route to inventory audit review.",
      from: ["draft"],
      to: "pending_review",
      allowedRoles: ["warehouse", "finance_manager"],
      tone: "primary",
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message: "Inventory adjustment must contain at least one line item before submission.",
        },
        {
          type: "field_positive",
          field: "totalValueCents",
          message: "Inventory adjustment write-off value must be greater than $0.00.",
        },
      ],
      ledgerHooks: [],
    },
    {
      id: "return_draft",
      label: "Return to Draft",
      description: "Send adjustment back to warehouse staff for recount or supporting evidence.",
      from: ["pending_review"],
      to: "draft",
      allowedRoles: ["inventory_auditor", "finance_manager"],
      tone: "warning",
      requiresReason: true,
      guards: [],
      ledgerHooks: [],
    },
    {
      id: "post_writeoff",
      label: "Post Write-Off",
      description: "Approve shrinkage write-off and post balanced GL entry against Inventory.",
      from: ["pending_review"],
      to: "posted",
      allowedRoles: ["inventory_auditor", "finance_manager"],
      tone: "success",
      requiresApprovalDiff: true,
      guards: [
        { type: "non_empty_lines", relation: "items" },
        { type: "field_positive", field: "totalValueCents" },
      ],
      ledgerHooks: [
        {
          id: "post_inventory_writeoff",
          descriptionTemplate:
            "Inventory Write-Off {{adjustmentNumber}} ({{warehouseCode}} - {{reasonCategory}})",
          entries: [
            {
              accountCode: "5200",
              side: "debit",
              amount: { kind: "field", field: "totalValueCents" },
              memoTemplate: "Inventory shrinkage & variance expense for {{adjustmentNumber}}",
            },
            {
              accountCode: "1300",
              side: "credit",
              amount: { kind: "field", field: "totalValueCents" },
              memoTemplate:
                "Inventory balance write-off at {{warehouseCode}} ({{adjustmentNumber}})",
            },
          ],
        },
      ],
    },
    {
      id: "reject",
      label: "Reject Adjustment",
      description: "Permanently reject inventory adjustment prior to GL posting.",
      from: ["draft", "pending_review"],
      to: "rejected",
      allowedRoles: ["warehouse", "inventory_auditor", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      confirmMessage: "Rejecting an inventory adjustment is permanent and cannot be undone.",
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
        title: "Inventory Adjustments",
        subtitle:
          "Cycle-count, damage, and shrinkage write-offs backed by immutable double-entry GL",
        columns: [
          "adjustmentNumber",
          "warehouseCode",
          "reasonCategory",
          "adjustmentDate",
          "totalValueCents",
          "state",
        ],
        searchableFields: ["adjustmentNumber", "warehouseCode", "reasonCategory"],
        defaultSort: { field: "createdAt", direction: "desc" },
        metrics: [
          {
            id: "total_adjustments",
            label: "Total Adjustments",
            aggregation: "count",
            format: "integer",
          },
          {
            id: "pending_review_count",
            label: "Pending Review",
            aggregation: "count",
            filterStates: ["pending_review"],
            format: "integer",
          },
          {
            id: "pending_writeoff_value",
            label: "Pending Write-Off",
            aggregation: "sum",
            field: "totalValueCents",
            filterStates: ["pending_review"],
            format: "money",
          },
          {
            id: "posted_writeoff_value",
            label: "Posted Write-Offs",
            aggregation: "sum",
            field: "totalValueCents",
            filterStates: ["posted"],
            format: "money",
          },
        ],
      },
      detail: {
        titleField: "adjustmentNumber",
        subtitleField: "warehouseCode",
        sections: [
          {
            id: "adjustment_info",
            title: "Warehouse & Classification",
            fields: ["adjustmentNumber", "warehouseCode", "reasonCategory", "adjustmentDate"],
          },
          {
            id: "valuation",
            title: "Valuation",
            fields: ["currency", "totalValueCents"],
          },
          {
            id: "memo",
            title: "Audit Notes",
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
      hardwareBridges: ["barcode", "scale"],
      printable: true,
    },
    mobile: {
      offlineQueueableTransitions: ["submit_review"],
      captureModes: ["barcode", "camera"],
      cardFields: ["adjustmentNumber", "warehouseCode", "reasonCategory", "totalValueCents"],
    },
  },
});
