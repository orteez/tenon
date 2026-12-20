import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";

export const notesPayableManifest: ModuleManifest = defineModule({
  id: "notes-payable",
  name: "Notes Payable",
  version: "1.0.0",
  description:
    "Term loan and notes payable debt financing lifecycle covering loan funding into Operating Cash (1000) / Notes Payable (2400), periodic Interest Expense (6500) payments, and principal repayment.",
  entityName: "NotePayable",
  tableName: "notes_payable",

  fields: [
    {
      name: "noteRef",
      label: "Note Ref",
      type: "string",
      required: true,
      surfaceHint: "monospace",
      placeholder: "NP-2026-001",
    },
    {
      name: "lenderName",
      label: "Lender",
      type: "string",
      required: true,
      placeholder: "First Meridian Bank, N.A.",
    },
    {
      name: "facilityType",
      label: "Facility Type",
      type: "enum",
      required: true,
      defaultValue: "TERM_LOAN",
      enumValues: ["TERM_LOAN", "LINE_OF_CREDIT", "EQUIPMENT_NOTE", "BRIDGE_LOAN"],
      surfaceHint: "badge",
    },
    {
      name: "annualRateBps",
      label: "Annual Rate (bps)",
      type: "integer",
      required: true,
      placeholder: "725",
      description: "Annual stated interest rate in basis points (e.g. 725 = 7.25%).",
    },
    {
      name: "fundingDate",
      label: "Funding Date",
      type: "date",
      required: true,
    },
    {
      name: "maturityDate",
      label: "Maturity Date",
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
      name: "principalCents",
      label: "Principal",
      type: "money",
      required: true,
      readOnly: true,
      surfaceHint: "currency",
      computed: {
        kind: "line_sum",
        relation: "tranches",
        field: "trancheAmountCents",
      },
    },
    {
      name: "interestPaymentCents",
      label: "Interest Payment",
      type: "money",
      required: true,
      surfaceHint: "currency",
      description: "Interest amount settled on each scheduled interest payment.",
    },
    {
      name: "notes",
      label: "Loan Notes",
      type: "text",
      required: false,
      surfaceHint: "multiline",
      placeholder: "Covenants, collateral, amortization schedule, or lender contact notes...",
    },
  ],

  relations: [
    {
      name: "tranches",
      label: "Principal Tranches",
      kind: "line_items",
      lineFields: [
        {
          name: "trancheCode",
          label: "Tranche",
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
          label: "Units",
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
          name: "trancheAmountCents",
          label: "Tranche Amount",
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
      id: "loan_officer",
      label: "Loan Officer",
      permissions: ["read", "create", "update", "transition"],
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
      code: "2400",
      name: "Notes Payable",
      type: "liability",
      normalBalance: "credit",
    },
    {
      code: "6500",
      name: "Interest Expense",
      type: "expense",
      normalBalance: "debit",
    },
  ],

  states: [
    {
      id: "draft",
      label: "Draft",
      description: "Editable loan agreement terms and principal tranches prior to lender funding.",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: [
        "lenderName",
        "facilityType",
        "annualRateBps",
        "fundingDate",
        "maturityDate",
        "interestPaymentCents",
        "notes",
      ],
      editableRelations: ["tranches"],
    },
    {
      id: "active",
      label: "Active",
      description:
        "Loan funded into Operating Cash; outstanding principal carried as Notes Payable liability.",
      initial: false,
      terminal: false,
      tone: "info",
      editableFields: ["interestPaymentCents", "notes"],
      editableRelations: [],
    },
    {
      id: "repaid",
      label: "Repaid",
      description: "Outstanding principal repaid in full and Notes Payable liability extinguished.",
      initial: false,
      terminal: true,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "cancelled",
      label: "Cancelled",
      description: "Loan agreement cancelled prior to lender funding.",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],

  transitions: [
    {
      id: "fund_loan",
      label: "Fund Loan",
      description:
        "Confirm lender disbursement and post Operating Cash / Notes Payable liability for the principal.",
      from: ["draft"],
      to: "active",
      allowedRoles: ["treasurer", "finance_manager"],
      tone: "primary",
      requiresApprovalDiff: true,
      guards: [
        {
          type: "non_empty_lines",
          relation: "tranches",
          message: "Note must contain at least one principal tranche before funding.",
        },
        {
          type: "field_positive",
          field: "principalCents",
          message: "Loan principal must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_loan_funding",
          descriptionTemplate: "Loan Funded for {{noteRef}} ({{lenderName}})",
          entries: [
            {
              accountCode: "1000",
              side: "debit",
              amount: { kind: "field", field: "principalCents" },
              memoTemplate: "Loan proceeds received from {{lenderName}}",
            },
            {
              accountCode: "2400",
              side: "credit",
              amount: { kind: "field", field: "principalCents" },
              memoTemplate: "Notes Payable principal recorded for {{noteRef}} ({{facilityType}})",
            },
          ],
        },
      ],
    },
    {
      id: "pay_interest",
      label: "Pay Interest",
      description:
        "Settle a scheduled interest payment from Operating Cash and recognize Interest Expense.",
      from: ["active"],
      to: "active",
      allowedRoles: ["treasurer", "finance_manager"],
      tone: "secondary",
      guards: [
        {
          type: "field_positive",
          field: "interestPaymentCents",
          message: "Interest payment must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_interest_payment",
          descriptionTemplate: "Interest Paid on {{noteRef}} ({{lenderName}})",
          entries: [
            {
              accountCode: "6500",
              side: "debit",
              amount: { kind: "field", field: "interestPaymentCents" },
              memoTemplate: "Interest Expense on {{noteRef}} at {{annualRateBps}} bps",
            },
            {
              accountCode: "1000",
              side: "credit",
              amount: { kind: "field", field: "interestPaymentCents" },
              memoTemplate: "Interest payment remitted to {{lenderName}}",
            },
          ],
        },
      ],
    },
    {
      id: "repay_loan",
      label: "Repay Loan",
      description:
        "Repay outstanding principal from Operating Cash and extinguish the Notes Payable liability.",
      from: ["active"],
      to: "repaid",
      allowedRoles: ["treasurer", "finance_manager"],
      tone: "success",
      requiresApprovalDiff: true,
      guards: [
        {
          type: "field_positive",
          field: "principalCents",
          message: "Loan principal must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_loan_repayment",
          descriptionTemplate: "Loan Repaid for {{noteRef}} ({{lenderName}})",
          entries: [
            {
              accountCode: "2400",
              side: "debit",
              amount: { kind: "field", field: "principalCents" },
              memoTemplate: "Extinguish Notes Payable principal for {{noteRef}}",
            },
            {
              accountCode: "1000",
              side: "credit",
              amount: { kind: "field", field: "principalCents" },
              memoTemplate: "Principal repayment remitted to {{lenderName}}",
            },
          ],
        },
      ],
    },
    {
      id: "cancel",
      label: "Cancel Note",
      description: "Permanently cancel a draft loan agreement prior to lender funding.",
      from: ["draft"],
      to: "cancelled",
      allowedRoles: ["loan_officer", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      confirmMessage: "Cancelling a loan agreement is permanent and cannot be undone.",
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
        title: "Notes Payable",
        subtitle:
          "Manifest-driven term loan funding, interest, and repayment backed by immutable double-entry GL",
        columns: [
          "noteRef",
          "lenderName",
          "facilityType",
          "annualRateBps",
          "maturityDate",
          "principalCents",
          "state",
        ],
        searchableFields: ["noteRef", "lenderName", "facilityType"],
        defaultSort: { field: "createdAt", direction: "desc" },
        metrics: [
          {
            id: "total_notes",
            label: "Total Notes",
            aggregation: "count",
            format: "integer",
          },
          {
            id: "outstanding_principal",
            label: "Outstanding Principal",
            aggregation: "sum",
            field: "principalCents",
            filterStates: ["active"],
            format: "money",
          },
          {
            id: "repaid_principal",
            label: "Repaid Principal",
            aggregation: "sum",
            field: "principalCents",
            filterStates: ["repaid"],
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
        titleField: "noteRef",
        subtitleField: "lenderName",
        sections: [
          {
            id: "lender_info",
            title: "Lender & Facility",
            fields: ["noteRef", "lenderName", "facilityType"],
          },
          {
            id: "loan_terms",
            title: "Terms & Principal",
            fields: [
              "annualRateBps",
              "fundingDate",
              "maturityDate",
              "currency",
              "principalCents",
              "interestPaymentCents",
            ],
          },
          {
            id: "memo",
            title: "Notes",
            fields: ["notes"],
          },
        ],
        lineItemRelation: "tranches",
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
      printable: true,
    },
    mobile: {
      offlineQueueableTransitions: ["cancel"],
      captureModes: ["camera", "signature"],
      cardFields: ["noteRef", "lenderName", "principalCents", "maturityDate"],
    },
  },
});
