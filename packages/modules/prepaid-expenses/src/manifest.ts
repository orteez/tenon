import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";

export const prepaidExpensesManifest: ModuleManifest = defineModule({
  id: "prepaid-expenses",
  name: "Prepaid Expenses",
  version: "1.0.0",
  description:
    "Prepaid vendor expense lifecycle covering upfront cash payment into Prepaid Expenses (1400) and monthly straight-line amortization into Insurance & Subscriptions Expense (6400).",
  entityName: "PrepaidExpense",
  tableName: "prepaid_expenses",

  fields: [
    {
      name: "prepaidRef",
      label: "Prepaid Ref",
      type: "string",
      required: true,
      surfaceHint: "monospace",
      placeholder: "PPE-2026-001",
    },
    {
      name: "vendorName",
      label: "Vendor",
      type: "string",
      required: true,
      placeholder: "Granite Mutual Insurance Co.",
    },
    {
      name: "category",
      label: "Category",
      type: "enum",
      required: true,
      defaultValue: "INSURANCE",
      enumValues: ["INSURANCE", "SOFTWARE", "RENT"],
      surfaceHint: "badge",
    },
    {
      name: "coverageStart",
      label: "Coverage Start",
      type: "date",
      required: true,
    },
    {
      name: "coverageEnd",
      label: "Coverage End",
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
      label: "Prepaid Amount",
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
      label: "Prepaid Notes",
      type: "text",
      required: false,
      surfaceHint: "multiline",
      placeholder:
        "Policy number, subscription order form, lease reference, or amortization notes...",
    },
  ],

  relations: [
    {
      name: "items",
      label: "Prepaid Line Items",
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
      id: "ap_clerk",
      label: "Accounts Payable Clerk",
      permissions: ["read", "create", "update", "transition"],
    },
    {
      id: "treasurer",
      label: "Treasurer",
      permissions: ["read", "transition"],
    },
    {
      id: "accountant",
      label: "Staff Accountant",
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
      code: "1400",
      name: "Prepaid Expenses",
      type: "asset",
      normalBalance: "debit",
    },
    {
      code: "6400",
      name: "Insurance & Subscriptions Expense",
      type: "expense",
      normalBalance: "debit",
    },
  ],

  states: [
    {
      id: "draft",
      label: "Draft",
      description: "Editable prepaid expense schedule prior to upfront vendor payment.",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: ["vendorName", "category", "coverageStart", "coverageEnd", "notes"],
      editableRelations: ["items"],
    },
    {
      id: "prepaid",
      label: "Prepaid",
      description:
        "Upfront vendor payment recorded as a Prepaid Expenses asset and released monthly on a straight-line schedule over the coverage period. Amount, line items, and coverage dates are locked.",
      initial: false,
      terminal: false,
      tone: "info",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "amortized",
      label: "Amortized",
      description:
        "Final monthly installment posted; Prepaid Expenses asset fully reclassified to Insurance & Subscriptions Expense.",
      initial: false,
      terminal: true,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "cancelled",
      label: "Cancelled",
      description: "Prepaid expense schedule cancelled prior to vendor payment.",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],

  transitions: [
    {
      id: "pay_upfront",
      label: "Pay Upfront",
      description:
        "Confirm upfront vendor payment and post Prepaid Expenses asset / Operating Cash.",
      from: ["draft"],
      to: "prepaid",
      allowedRoles: ["treasurer", "finance_manager"],
      tone: "primary",
      requiresApprovalDiff: true,
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message: "Prepaid expense must contain at least one line item before payment.",
        },
        {
          type: "field_positive",
          field: "amountCents",
          message: "Prepaid amount must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_prepaid_payment",
          descriptionTemplate: "Upfront Prepayment for {{prepaidRef}} ({{vendorName}})",
          entries: [
            {
              accountCode: "1400",
              side: "debit",
              amount: { kind: "field", field: "amountCents" },
              memoTemplate: "Prepaid Expenses asset recorded for {{prepaidRef}} ({{category}})",
            },
            {
              accountCode: "1000",
              side: "credit",
              amount: { kind: "field", field: "amountCents" },
              memoTemplate: "Upfront cash payment to {{vendorName}}",
            },
          ],
        },
      ],
    },
    {
      id: "amortize_period",
      label: "Amortize Period",
      description:
        "Release one monthly straight-line installment of the Prepaid Expenses asset into Insurance & Subscriptions Expense; the final installment moves the prepaid to Amortized.",
      from: ["prepaid"],
      to: "prepaid",
      allowedRoles: ["accountant", "finance_manager"],
      tone: "success",
      schedule: { cadence: "monthly", completesTo: "amortized" },
      guards: [
        {
          type: "field_positive",
          field: "amountCents",
          message: "Prepaid amount must be greater than $0.00.",
        },
        {
          type: "field_present",
          field: "coverageStart",
          message: "Coverage start date is required to amortize the prepaid expense.",
        },
        {
          type: "field_present",
          field: "coverageEnd",
          message: "Coverage end date is required to amortize the prepaid expense.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_prepaid_amortization",
          descriptionTemplate: "Monthly Prepaid Amortization for {{prepaidRef}} ({{vendorName}})",
          entries: [
            {
              accountCode: "6400",
              side: "debit",
              amount: {
                kind: "straight_line",
                totalField: "amountCents",
                startField: "coverageStart",
                endField: "coverageEnd",
              },
              memoTemplate: "{{category}} expense recognized for {{prepaidRef}} ({{vendorName}})",
            },
            {
              accountCode: "1400",
              side: "credit",
              amount: {
                kind: "straight_line",
                totalField: "amountCents",
                startField: "coverageStart",
                endField: "coverageEnd",
              },
              memoTemplate: "Release Prepaid Expenses asset for {{prepaidRef}}",
            },
          ],
        },
      ],
    },
    {
      id: "cancel",
      label: "Cancel Prepaid",
      description: "Permanently cancel draft prepaid expense prior to vendor payment.",
      from: ["draft"],
      to: "cancelled",
      allowedRoles: ["ap_clerk", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      confirmMessage: "Cancelling a prepaid expense is permanent and cannot be undone.",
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
        title: "Prepaid Expenses",
        subtitle:
          "Manifest-driven prepaid asset and expense amortization backed by immutable double-entry GL",
        columns: [
          "prepaidRef",
          "vendorName",
          "category",
          "coverageStart",
          "coverageEnd",
          "amountCents",
          "state",
        ],
        searchableFields: ["prepaidRef", "vendorName", "category"],
        defaultSort: { field: "createdAt", direction: "desc" },
        metrics: [
          {
            id: "total_prepaids",
            label: "Total Prepaids",
            aggregation: "count",
            format: "integer",
          },
          {
            id: "prepaid_balance",
            label: "Prepaid Cost (Amortizing)",
            aggregation: "sum",
            field: "amountCents",
            filterStates: ["prepaid"],
            format: "money",
          },
          {
            id: "amortized_expense",
            label: "Amortized Expense",
            aggregation: "sum",
            field: "amountCents",
            filterStates: ["amortized"],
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
        titleField: "prepaidRef",
        subtitleField: "vendorName",
        sections: [
          {
            id: "vendor_info",
            title: "Vendor & Category",
            fields: ["prepaidRef", "vendorName", "category"],
          },
          {
            id: "coverage_terms",
            title: "Coverage Period & Amount",
            fields: ["coverageStart", "coverageEnd", "currency", "amountCents"],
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
      cardFields: ["prepaidRef", "vendorName", "amountCents", "coverageEnd"],
    },
  },
});
