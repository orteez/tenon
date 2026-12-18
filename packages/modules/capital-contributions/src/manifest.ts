import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";

export const capitalContributionsManifest: ModuleManifest = defineModule({
  id: "capital-contributions",
  name: "Capital Contributions",
  version: "1.0.0",
  description:
    "Equity capital contribution lifecycle covering share tranche subscriptions, board authorization, and cash wire settlement into Common Stock & Paid-In Capital.",
  entityName: "CapitalContribution",
  tableName: "capital_contributions",

  fields: [
    {
      name: "contributionNumber",
      label: "Contribution Number",
      type: "string",
      required: true,
      surfaceHint: "monospace",
      placeholder: "EQ-2026-001",
    },
    {
      name: "investorName",
      label: "Investor",
      type: "string",
      required: true,
      placeholder: "Founders Equity Collective",
    },
    {
      name: "shareClass",
      label: "Share Class",
      type: "enum",
      required: true,
      defaultValue: "FOUNDER_COMMON",
      enumValues: ["FOUNDER_COMMON", "SEED_PREFERRED", "SERIES_A_PREFERRED"],
      surfaceHint: "badge",
    },
    {
      name: "closingDate",
      label: "Closing Date",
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
      name: "totalProceedsCents",
      label: "Total Proceeds",
      type: "money",
      required: true,
      readOnly: true,
      surfaceHint: "currency",
      computed: {
        kind: "line_sum",
        relation: "items",
        field: "lineProceedsCents",
      },
    },
    {
      name: "notes",
      label: "Subscription Notes",
      type: "text",
      required: false,
      surfaceHint: "multiline",
      placeholder:
        "Board resolution reference, wire instructions, or subscription agreement notes...",
    },
  ],

  relations: [
    {
      name: "items",
      label: "Share Tranches",
      kind: "line_items",
      lineFields: [
        {
          name: "certificateCode",
          label: "Certificate Code",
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
          name: "sharesIssued",
          label: "Shares Issued",
          type: "integer",
          required: true,
          min: 1,
          defaultValue: 1,
        },
        {
          name: "pricePerShareCents",
          label: "Price / Share",
          type: "money",
          required: true,
          min: 1,
        },
        {
          name: "lineProceedsCents",
          label: "Line Proceeds",
          type: "money",
          required: true,
          readOnly: true,
          computed: {
            kind: "multiply",
            leftField: "sharesIssued",
            rightField: "pricePerShareCents",
          },
        },
      ],
    },
  ],

  roles: [
    {
      id: "legal_counsel",
      label: "Legal Counsel",
      permissions: ["read", "create", "update", "transition"],
    },
    {
      id: "board_member",
      label: "Board Member",
      permissions: ["read", "transition"],
    },
    {
      id: "treasurer",
      label: "Treasurer",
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
      code: "3000",
      name: "Common Stock & Paid-In Capital",
      type: "equity",
      normalBalance: "credit",
    },
  ],

  states: [
    {
      id: "draft",
      label: "Draft",
      description: "Editable equity subscription schedule prior to board resolution approval.",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: ["investorName", "shareClass", "closingDate", "notes"],
      editableRelations: ["items"],
    },
    {
      id: "board_approved",
      label: "Board Approved",
      description:
        "Share issuance authorized by board resolution; awaiting incoming wire settlement.",
      initial: false,
      terminal: false,
      tone: "info",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "funded",
      label: "Funded",
      description:
        "Investor wire settled in Operating Cash and credited to Common Stock & Paid-In Capital.",
      initial: false,
      terminal: true,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "cancelled",
      label: "Cancelled",
      description: "Capital contribution subscription withdrawn prior to cash funding.",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],

  transitions: [
    {
      id: "approve_board",
      label: "Approve Board Resolution",
      description: "Lock share tranches and record board authorization for equity issuance.",
      from: ["draft"],
      to: "board_approved",
      allowedRoles: ["board_member", "finance_manager"],
      tone: "primary",
      requiresApprovalDiff: true,
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message: "Capital contribution must contain at least one share tranche before approval.",
        },
        {
          type: "field_positive",
          field: "totalProceedsCents",
          message: "Total proceeds must be greater than $0.00.",
        },
      ],
      ledgerHooks: [],
    },
    {
      id: "return_draft",
      label: "Return to Draft",
      description: "Return board-approved subscription to draft for tranche or terms revision.",
      from: ["board_approved"],
      to: "draft",
      allowedRoles: ["board_member", "finance_manager"],
      tone: "warning",
      requiresReason: true,
      guards: [],
      ledgerHooks: [],
    },
    {
      id: "record_funding",
      label: "Record Wire Funding",
      description:
        "Confirm incoming wire settlement and post Operating Cash / Common Stock & Paid-In Capital.",
      from: ["board_approved"],
      to: "funded",
      allowedRoles: ["treasurer", "finance_manager"],
      tone: "success",
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message: "Capital contribution must contain at least one share tranche before funding.",
        },
        {
          type: "field_positive",
          field: "totalProceedsCents",
          message: "Total proceeds must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_capital_funding",
          descriptionTemplate:
            "Capital Contribution Funded for {{contributionNumber}} ({{investorName}})",
          entries: [
            {
              accountCode: "1000",
              side: "debit",
              amount: { kind: "field", field: "totalProceedsCents" },
              memoTemplate: "Operating cash wire received from {{investorName}}",
            },
            {
              accountCode: "3000",
              side: "credit",
              amount: { kind: "field", field: "totalProceedsCents" },
              memoTemplate:
                "Common Stock & Paid-In Capital credited for {{contributionNumber}} ({{shareClass}})",
            },
          ],
        },
      ],
    },
    {
      id: "cancel",
      label: "Cancel Contribution",
      description: "Permanently cancel equity contribution prior to funding settlement.",
      from: ["draft", "board_approved"],
      to: "cancelled",
      allowedRoles: ["legal_counsel", "board_member", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      confirmMessage: "Cancelling a capital contribution is permanent and cannot be undone.",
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
        title: "Capital Contributions",
        subtitle:
          "Manifest-driven equity capitalization workflow backed by immutable double-entry GL",
        columns: [
          "contributionNumber",
          "investorName",
          "shareClass",
          "closingDate",
          "totalProceedsCents",
          "state",
        ],
        searchableFields: ["contributionNumber", "investorName", "shareClass"],
        defaultSort: { field: "createdAt", direction: "desc" },
        metrics: [
          {
            id: "total_contributions",
            label: "Total Tranches",
            aggregation: "count",
            format: "integer",
          },
          {
            id: "awaiting_funding",
            label: "Awaiting Wire",
            aggregation: "sum",
            field: "totalProceedsCents",
            filterStates: ["board_approved"],
            format: "money",
          },
          {
            id: "funded_capital",
            label: "Funded Capital",
            aggregation: "sum",
            field: "totalProceedsCents",
            filterStates: ["funded"],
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
        titleField: "contributionNumber",
        subtitleField: "investorName",
        sections: [
          {
            id: "investor_info",
            title: "Investor & Equity Class",
            fields: ["contributionNumber", "investorName", "shareClass"],
          },
          {
            id: "closing_terms",
            title: "Closing & Proceeds",
            fields: ["closingDate", "currency", "totalProceedsCents"],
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
      offlineQueueableTransitions: ["approve_board"],
      captureModes: ["camera", "signature"],
      cardFields: ["contributionNumber", "investorName", "totalProceedsCents", "closingDate"],
    },
  },
});
