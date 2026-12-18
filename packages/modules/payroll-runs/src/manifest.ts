import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";

export const payrollRunsManifest: ModuleManifest = defineModule({
  id: "payroll-runs",
  name: "Payroll Runs",
  version: "1.0.0",
  description:
    "Payroll run lifecycle with CFO approval diff, salaries & wages expense accrual, and cash disbursement settlement.",
  entityName: "PayrollRun",
  tableName: "payroll_runs",

  fields: [
    {
      name: "runNumber",
      label: "Run Number",
      type: "string",
      required: true,
      surfaceHint: "monospace",
      placeholder: "PAY-2026-24",
    },
    {
      name: "payPeriodLabel",
      label: "Pay Period",
      type: "string",
      required: true,
      placeholder: "2026-12 Biweekly #2",
    },
    {
      name: "payDate",
      label: "Pay Date",
      type: "date",
      required: true,
    },
    {
      name: "payFrequency",
      label: "Pay Frequency",
      type: "enum",
      required: true,
      defaultValue: "BIWEEKLY",
      enumValues: ["BIWEEKLY", "SEMI_MONTHLY", "MONTHLY"],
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
      name: "totalGrossCents",
      label: "Total Gross Pay",
      type: "money",
      required: true,
      readOnly: true,
      surfaceHint: "currency",
      computed: {
        kind: "line_sum",
        relation: "items",
        field: "lineGrossCents",
      },
    },
    {
      name: "notes",
      label: "Payroll Notes",
      type: "text",
      required: false,
      surfaceHint: "multiline",
      placeholder: "Bonus adjustments, tax withholding context, or ACH batch reference...",
    },
  ],

  relations: [
    {
      name: "items",
      label: "Department Payroll Lines",
      kind: "line_items",
      lineFields: [
        {
          name: "department",
          label: "Department",
          type: "enum",
          required: true,
          defaultValue: "ENGINEERING",
          enumValues: ["ENGINEERING", "MANUFACTURING", "OPERATIONS", "SALES", "G_AND_A"],
        },
        {
          name: "costCode",
          label: "Cost Code",
          type: "string",
          required: true,
        },
        {
          name: "headcount",
          label: "Headcount",
          type: "integer",
          required: true,
          min: 1,
          defaultValue: 1,
        },
        {
          name: "avgPayCents",
          label: "Avg Gross Pay",
          type: "money",
          required: true,
          min: 1,
        },
        {
          name: "lineGrossCents",
          label: "Line Gross",
          type: "money",
          required: true,
          readOnly: true,
          computed: {
            kind: "multiply",
            leftField: "headcount",
            rightField: "avgPayCents",
          },
        },
      ],
    },
  ],

  roles: [
    {
      id: "payroll_clerk",
      label: "Payroll Clerk",
      permissions: ["read", "create", "update", "transition"],
    },
    {
      id: "cfo",
      label: "CFO",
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
      code: "2200",
      name: "Accrued Payroll & Taxes Payable",
      type: "liability",
      normalBalance: "credit",
    },
    {
      code: "6200",
      name: "Salaries & Wages Expense",
      type: "expense",
      normalBalance: "debit",
    },
  ],

  states: [
    {
      id: "draft",
      label: "Draft",
      description: "Editable payroll run prior to CFO review and expense accrual.",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: ["payPeriodLabel", "payDate", "payFrequency", "notes"],
      editableRelations: ["items"],
    },
    {
      id: "pending_cfo",
      label: "Pending CFO",
      description: "Locked for CFO approval prior to posting payroll expense accrual.",
      initial: false,
      terminal: false,
      tone: "warning",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "approved",
      label: "Approved",
      description:
        "CFO approved; Salaries & Wages Expense debited and Accrued Payroll Payable recognized.",
      initial: false,
      terminal: false,
      tone: "info",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "disbursed",
      label: "Disbursed",
      description: "Payroll disbursed from Operating Cash and Accrued Payroll Payable cleared.",
      initial: false,
      terminal: true,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "voided",
      label: "Voided",
      description: "Payroll run voided prior to CFO approval and GL accrual.",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],

  transitions: [
    {
      id: "submit_cfo",
      label: "Submit to CFO",
      description: "Lock department payroll lines and route run to CFO approval.",
      from: ["draft"],
      to: "pending_cfo",
      allowedRoles: ["payroll_clerk", "finance_manager"],
      tone: "primary",
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message: "Payroll run must contain at least one department line before submission.",
        },
        {
          type: "field_positive",
          field: "totalGrossCents",
          message: "Payroll run total gross pay must be greater than $0.00.",
        },
      ],
      ledgerHooks: [],
    },
    {
      id: "return_draft",
      label: "Return to Draft",
      description: "Return payroll run to payroll clerk for revisions with reason.",
      from: ["pending_cfo"],
      to: "draft",
      allowedRoles: ["cfo", "finance_manager"],
      tone: "warning",
      requiresReason: true,
      guards: [],
      ledgerHooks: [],
    },
    {
      id: "approve_payroll",
      label: "Approve Payroll",
      description:
        "Approve payroll run and accrue Salaries & Wages Expense against Accrued Payroll Payable.",
      from: ["pending_cfo"],
      to: "approved",
      allowedRoles: ["cfo", "finance_manager"],
      tone: "primary",
      requiresApprovalDiff: true,
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message: "Payroll run must contain at least one department line before approval.",
        },
        {
          type: "field_positive",
          field: "totalGrossCents",
          message: "Payroll run total gross pay must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "accrue_payroll_expense",
          descriptionTemplate: "Payroll Expense Accrual for {{runNumber}} ({{payPeriodLabel}})",
          entries: [
            {
              accountCode: "6200",
              side: "debit",
              amount: { kind: "field", field: "totalGrossCents" },
              memoTemplate: "Salaries & Wages Expense for {{runNumber}}",
            },
            {
              accountCode: "2200",
              side: "credit",
              amount: { kind: "field", field: "totalGrossCents" },
              memoTemplate: "Accrued Payroll & Taxes Payable for {{runNumber}}",
            },
          ],
        },
      ],
    },
    {
      id: "disburse",
      label: "Disburse Payroll",
      description: "Disburse payroll funds from Operating Cash and clear Accrued Payroll Payable.",
      from: ["approved"],
      to: "disbursed",
      allowedRoles: ["treasurer", "finance_manager"],
      tone: "success",
      guards: [
        {
          type: "field_positive",
          field: "totalGrossCents",
          message: "Payroll run total gross pay must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "disburse_payroll_cash",
          descriptionTemplate: "Payroll Cash Disbursement for {{runNumber}} ({{payPeriodLabel}})",
          entries: [
            {
              accountCode: "2200",
              side: "debit",
              amount: { kind: "field", field: "totalGrossCents" },
              memoTemplate: "Clear Accrued Payroll & Taxes Payable for {{runNumber}}",
            },
            {
              accountCode: "1000",
              side: "credit",
              amount: { kind: "field", field: "totalGrossCents" },
              memoTemplate: "Operating cash disbursement for {{runNumber}} ({{payPeriodLabel}})",
            },
          ],
        },
      ],
    },
    {
      id: "void_run",
      label: "Void Payroll Run",
      description: "Permanently void payroll run prior to CFO approval.",
      from: ["draft", "pending_cfo"],
      to: "voided",
      allowedRoles: ["payroll_clerk", "cfo", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      confirmMessage: "Voiding a payroll run is permanent and cannot be undone.",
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
        title: "Payroll Runs",
        subtitle:
          "Manifest-driven payroll accrual and disbursement workflow backed by immutable double-entry GL",
        columns: [
          "runNumber",
          "payPeriodLabel",
          "payFrequency",
          "payDate",
          "totalGrossCents",
          "state",
        ],
        searchableFields: ["runNumber", "payPeriodLabel", "payFrequency"],
        defaultSort: { field: "createdAt", direction: "desc" },
        metrics: [
          {
            id: "total_runs",
            label: "Total Runs",
            aggregation: "count",
            format: "integer",
          },
          {
            id: "pending_cfo_count",
            label: "Pending CFO",
            aggregation: "count",
            filterStates: ["pending_cfo"],
            format: "integer",
          },
          {
            id: "accrued_payable",
            label: "Accrued Payable",
            aggregation: "sum",
            field: "totalGrossCents",
            filterStates: ["approved"],
            format: "money",
          },
          {
            id: "disbursed_payroll",
            label: "Disbursed Payroll",
            aggregation: "sum",
            field: "totalGrossCents",
            filterStates: ["disbursed"],
            format: "money",
          },
        ],
      },
      detail: {
        titleField: "runNumber",
        subtitleField: "payPeriodLabel",
        sections: [
          {
            id: "run_schedule",
            title: "Payroll Schedule",
            fields: ["runNumber", "payPeriodLabel", "payDate", "payFrequency"],
          },
          {
            id: "financial_summary",
            title: "Financial Summary",
            fields: ["currency", "totalGrossCents"],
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
      offlineQueueableTransitions: ["submit_cfo"],
      captureModes: ["camera", "signature"],
      cardFields: ["runNumber", "payPeriodLabel", "totalGrossCents", "payDate"],
    },
  },
});
