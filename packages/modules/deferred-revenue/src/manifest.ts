import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";

export const deferredRevenueManifest: ModuleManifest = defineModule({
  id: "deferred-revenue",
  name: "Deferred Revenue",
  version: "1.0.0",
  description:
    "Prepaid customer contract liability lifecycle covering upfront cash collection into Deferred Revenue (2300) and monthly straight-line (ASC 606 ratable) revenue recognition into Revenue (4000) over the service period.",
  entityName: "DeferredRevenue",
  tableName: "deferred_revenue",

  fields: [
    {
      name: "contractRef",
      label: "Contract Ref",
      type: "string",
      required: true,
      surfaceHint: "monospace",
      placeholder: "DEF-2026-001",
    },
    {
      name: "customerName",
      label: "Customer",
      type: "string",
      required: true,
      placeholder: "Helios Analytics Corp.",
    },
    {
      name: "billingCycle",
      label: "Billing Cycle",
      type: "enum",
      required: true,
      defaultValue: "ANNUAL",
      enumValues: ["ANNUAL", "QUARTERLY", "MULTI_YEAR"],
      surfaceHint: "badge",
    },
    {
      name: "servicePeriodStart",
      label: "Service Start",
      type: "date",
      required: true,
    },
    {
      name: "servicePeriodEnd",
      label: "Service End",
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
      name: "amountCents",
      label: "Contract Amount",
      type: "money",
      required: true,
      readOnly: true,
      surfaceHint: "currency",
      computed: {
        kind: "line_sum",
        relation: "items",
        field: "lineAmountCents",
      },
    },
    {
      name: "notes",
      label: "Contract Notes",
      type: "text",
      required: false,
      surfaceHint: "multiline",
      placeholder: "Order form reference, ASC 606 performance obligations, or recognition notes...",
    },
  ],

  relations: [
    {
      name: "items",
      label: "Contract Line Items",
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
          name: "quantity",
          label: "Qty",
          type: "integer",
          required: true,
          min: 1,
          defaultValue: 1,
        },
        {
          name: "unitPriceCents",
          label: "Unit Price",
          type: "money",
          required: true,
          min: 1,
        },
        {
          name: "lineAmountCents",
          label: "Line Amount",
          type: "money",
          required: true,
          readOnly: true,
          computed: {
            kind: "multiply",
            leftField: "quantity",
            rightField: "unitPriceCents",
          },
        },
      ],
    },
  ],

  roles: [
    {
      id: "billing_ops",
      label: "Billing Operations",
      permissions: ["read", "create", "update", "transition"],
    },
    {
      id: "treasurer",
      label: "Treasurer",
      permissions: ["read", "transition"],
    },
    {
      id: "revenue_accountant",
      label: "Revenue Accountant",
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
      code: "1000",
      name: "Cash - Operating",
      type: "asset",
      normalBalance: "debit",
    },
    {
      code: "2300",
      name: "Deferred Revenue",
      type: "liability",
      normalBalance: "credit",
    },
    {
      code: "4000",
      name: "Product & Service Revenue",
      type: "revenue",
      normalBalance: "credit",
    },
  ],

  states: [
    {
      id: "draft",
      label: "Draft",
      description: "Editable prepaid customer contract schedule prior to upfront cash collection.",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: [
        "customerName",
        "billingCycle",
        "servicePeriodStart",
        "servicePeriodEnd",
        "notes",
      ],
      editableRelations: ["items"],
    },
    {
      id: "collected",
      label: "Collected",
      description:
        "Upfront payment settled in Operating Cash and recorded as Deferred Revenue liability; monthly installments are recognized ratably until the schedule completes. Contract amount and service period are locked.",
      initial: false,
      terminal: false,
      tone: "info",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "recognized",
      label: "Recognized",
      description:
        "Service period fully delivered; every monthly installment of Deferred Revenue reclassified to Product & Service Revenue.",
      initial: false,
      terminal: true,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "cancelled",
      label: "Cancelled",
      description: "Deferred revenue contract schedule cancelled prior to cash collection.",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],

  transitions: [
    {
      id: "collect_upfront",
      label: "Collect Upfront Payment",
      description:
        "Confirm prepaid customer cash receipt and post Operating Cash / Deferred Revenue liability.",
      from: ["draft"],
      to: "collected",
      allowedRoles: ["treasurer", "finance_manager"],
      tone: "primary",
      requiresApprovalDiff: true,
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message:
            "Deferred revenue contract must contain at least one line item before collection.",
        },
        {
          type: "field_positive",
          field: "amountCents",
          message: "Contract amount must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_deferred_collection",
          descriptionTemplate: "Upfront Cash Collected for {{contractRef}} ({{customerName}})",
          entries: [
            {
              accountCode: "1000",
              side: "debit",
              amount: { kind: "field", field: "amountCents" },
              memoTemplate: "Prepaid customer cash receipt from {{customerName}}",
            },
            {
              accountCode: "2300",
              side: "credit",
              amount: { kind: "field", field: "amountCents" },
              memoTemplate:
                "Deferred Revenue liability recorded for {{contractRef}} ({{billingCycle}})",
            },
          ],
        },
      ],
    },
    {
      id: "recognize_period",
      label: "Recognize Monthly Revenue",
      description:
        "Release one straight-line monthly installment of Deferred Revenue into Product & Service Revenue (ASC 606 ratable recognition over the service period). The final installment absorbs rounding and completes the contract to Recognized.",
      from: ["collected"],
      to: "collected",
      allowedRoles: ["revenue_accountant", "finance_manager"],
      tone: "success",
      schedule: { cadence: "monthly", completesTo: "recognized" },
      guards: [
        {
          type: "field_positive",
          field: "amountCents",
          message: "Contract amount must be greater than $0.00.",
        },
        {
          type: "field_present",
          field: "servicePeriodStart",
          message: "Service start date is required to schedule ratable revenue recognition.",
        },
        {
          type: "field_present",
          field: "servicePeriodEnd",
          message: "Service end date is required to schedule ratable revenue recognition.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_deferred_recognition",
          descriptionTemplate:
            "Monthly Deferred Revenue Recognized for {{contractRef}} ({{customerName}})",
          entries: [
            {
              accountCode: "2300",
              side: "debit",
              amount: {
                kind: "straight_line",
                totalField: "amountCents",
                startField: "servicePeriodStart",
                endField: "servicePeriodEnd",
              },
              memoTemplate: "Release monthly Deferred Revenue installment for {{contractRef}}",
            },
            {
              accountCode: "4000",
              side: "credit",
              amount: {
                kind: "straight_line",
                totalField: "amountCents",
                startField: "servicePeriodStart",
                endField: "servicePeriodEnd",
              },
              memoTemplate:
                "Ratable Product & Service Revenue recognized for {{contractRef}} ({{customerName}})",
            },
          ],
        },
      ],
    },
    {
      id: "cancel",
      label: "Cancel Contract",
      description: "Permanently cancel draft deferred revenue contract prior to cash collection.",
      from: ["draft"],
      to: "cancelled",
      allowedRoles: ["billing_ops", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      confirmMessage: "Cancelling a deferred revenue contract is permanent and cannot be undone.",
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
        title: "Deferred Revenue",
        subtitle:
          "Manifest-driven prepaid contract liability and revenue recognition backed by immutable double-entry GL",
        columns: [
          "contractRef",
          "customerName",
          "billingCycle",
          "servicePeriodStart",
          "servicePeriodEnd",
          "amountCents",
          "state",
        ],
        searchableFields: ["contractRef", "customerName", "billingCycle"],
        defaultSort: { field: "createdAt", direction: "desc" },
        metrics: [
          {
            id: "total_contracts",
            label: "Total Contracts",
            aggregation: "count",
            format: "integer",
          },
          {
            id: "deferred_balance",
            label: "In Recognition (Contract Value)",
            aggregation: "sum",
            field: "amountCents",
            filterStates: ["collected"],
            format: "money",
          },
          {
            id: "recognized_revenue",
            label: "Recognized Revenue",
            aggregation: "sum",
            field: "amountCents",
            filterStates: ["recognized"],
            format: "money",
          },
          {
            id: "draft_count",
            label: "Drafts",
            aggregation: "count",
            filterStates: ["draft"],
            format: "integer",
          },
        ],
      },
      detail: {
        titleField: "contractRef",
        subtitleField: "customerName",
        sections: [
          {
            id: "contract_info",
            title: "Customer & Contract",
            fields: ["contractRef", "customerName", "billingCycle"],
          },
          {
            id: "recognition_terms",
            title: "Service Period & Amount",
            fields: ["servicePeriodStart", "servicePeriodEnd", "currency", "amountCents"],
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
      hardwareBridges: ["receipt_printer"],
      printable: true,
    },
    mobile: {
      offlineQueueableTransitions: ["cancel"],
      captureModes: ["camera", "signature"],
      cardFields: ["contractRef", "customerName", "amountCents", "servicePeriodEnd"],
    },
  },
});
