import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";

export const fixedAssetsManifest: ModuleManifest = defineModule({
  id: "fixed-assets",
  name: "Fixed Assets",
  version: "1.0.0",
  description:
    "Fixed asset capitalization, monthly straight-line depreciation expense & accumulated depreciation contra-asset tracking, and asset disposal backed by double-entry GL.",
  entityName: "FixedAsset",
  tableName: "fixed_assets",

  fields: [
    {
      name: "assetTag",
      label: "Asset Tag",
      type: "string",
      required: true,
      surfaceHint: "monospace",
      placeholder: "FA-2026-001",
    },
    {
      name: "assetName",
      label: "Asset Name",
      type: "string",
      required: true,
      placeholder: "5-Axis CNC Machining Center",
    },
    {
      name: "assetCategory",
      label: "Asset Category",
      type: "enum",
      required: true,
      defaultValue: "MACHINERY",
      enumValues: ["MACHINERY", "COMPUTE_HARDWARE", "VEHICLES", "FACILITY_EQUIPMENT"],
      surfaceHint: "badge",
    },
    {
      name: "inServiceDate",
      label: "In-Service Date",
      type: "date",
      required: true,
    },
    {
      name: "usefulLifeMonths",
      label: "Useful Life (Months)",
      type: "integer",
      required: true,
      defaultValue: 60,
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
      name: "capitalizedCostCents",
      label: "Capitalized Cost",
      type: "money",
      required: true,
      readOnly: true,
      surfaceHint: "currency",
      computed: {
        kind: "line_sum",
        relation: "items",
        field: "lineCostCents",
      },
    },
    {
      name: "notes",
      label: "Asset Notes",
      type: "text",
      required: false,
      surfaceHint: "multiline",
      placeholder: "Facility bay location, warranty terms, or maintenance schedule...",
    },
  ],

  relations: [
    {
      name: "items",
      label: "Asset Components",
      kind: "line_items",
      lineFields: [
        {
          name: "serialNumber",
          label: "Serial Number",
          type: "string",
          required: true,
        },
        {
          name: "component",
          label: "Component",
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
          name: "unitCostCents",
          label: "Unit Cost",
          type: "money",
          required: true,
          min: 1,
        },
        {
          name: "lineCostCents",
          label: "Line Cost",
          type: "money",
          required: true,
          readOnly: true,
          computed: {
            kind: "multiply",
            leftField: "quantity",
            rightField: "unitCostCents",
          },
        },
      ],
    },
  ],

  roles: [
    {
      id: "asset_custodian",
      label: "Asset Custodian",
      permissions: ["read", "create", "update", "transition"],
    },
    {
      id: "accountant",
      label: "Accountant",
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
      code: "1500",
      name: "Property, Plant & Equipment",
      type: "asset",
      normalBalance: "debit",
    },
    {
      code: "1510",
      name: "Accumulated Depreciation",
      type: "asset",
      normalBalance: "credit",
    },
    {
      code: "6300",
      name: "Depreciation Expense",
      type: "expense",
      normalBalance: "debit",
    },
  ],

  states: [
    {
      id: "draft",
      label: "Draft",
      description: "Editable fixed asset registration prior to capitalization.",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: ["assetName", "assetCategory", "inServiceDate", "usefulLifeMonths", "notes"],
      editableRelations: ["items"],
    },
    {
      id: "active",
      label: "Active",
      description:
        "Asset capitalized into Property, Plant & Equipment and depreciating monthly on a straight-line schedule.",
      initial: false,
      terminal: false,
      tone: "info",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "depreciated",
      label: "Depreciated",
      description:
        "Fully depreciated: the full capitalized cost has been posted to Accumulated Depreciation over the useful life.",
      initial: false,
      terminal: false,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "disposed",
      label: "Disposed",
      description: "Fixed asset permanently retired and removed from active service.",
      initial: false,
      terminal: true,
      tone: "neutral",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "cancelled",
      label: "Cancelled",
      description: "Draft fixed asset registration voided prior to capitalization.",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],

  transitions: [
    {
      id: "capitalize",
      label: "Capitalize Asset",
      description:
        "Lock asset components, capitalize Property, Plant & Equipment, and credit Operating Cash.",
      from: ["draft"],
      to: "active",
      allowedRoles: ["accountant", "finance_manager"],
      tone: "primary",
      requiresApprovalDiff: true,
      guards: [
        {
          type: "non_empty_lines",
          relation: "items",
          message: "Fixed asset must contain at least one component before capitalization.",
        },
        {
          type: "field_positive",
          field: "capitalizedCostCents",
          message: "Capitalized cost must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "capitalize_ppe",
          descriptionTemplate: "Capitalize Fixed Asset {{assetTag}} ({{assetName}})",
          entries: [
            {
              accountCode: "1500",
              side: "debit",
              amount: { kind: "field", field: "capitalizedCostCents" },
              memoTemplate: "Property, Plant & Equipment capitalized for {{assetTag}}",
            },
            {
              accountCode: "1000",
              side: "credit",
              amount: { kind: "field", field: "capitalizedCostCents" },
              memoTemplate: "Operating cash disbursement for {{assetName}}",
            },
          ],
        },
      ],
    },
    {
      // Monthly straight-line depreciation over useful life, zero salvage value:
      // each run posts floor(capitalizedCostCents / usefulLifeMonths) and the final
      // installment absorbs the rounding remainder, so the schedule posts exactly the
      // capitalized cost. The last installment moves the asset to `depreciated`.
      //
      // Limitation: the schedule does not gate on `inServiceDate`. The kernel's
      // `not_started` start gate only exists for the startField/endField variant of
      // straight_line; with installmentsField the first runner pass after capitalization
      // posts the first installment regardless of the in-service date.
      id: "depreciate_period",
      label: "Depreciate Period",
      description:
        "Post one month of straight-line depreciation expense against the Accumulated Depreciation contra-asset.",
      from: ["active"],
      to: "active",
      allowedRoles: ["accountant", "finance_manager"],
      tone: "success",
      schedule: { cadence: "monthly", completesTo: "depreciated" },
      guards: [
        {
          type: "field_present",
          field: "usefulLifeMonths",
          message: "Useful life (months) is required to compute straight-line depreciation.",
        },
        {
          type: "field_positive",
          field: "usefulLifeMonths",
          message: "Useful life must be at least 1 month.",
        },
        {
          type: "field_positive",
          field: "capitalizedCostCents",
          message: "Capitalized cost must be greater than $0.00.",
        },
      ],
      ledgerHooks: [
        {
          id: "post_depreciation",
          descriptionTemplate: "Monthly Depreciation for {{assetTag}} ({{assetName}})",
          entries: [
            {
              accountCode: "6300",
              side: "debit",
              amount: {
                kind: "straight_line",
                totalField: "capitalizedCostCents",
                installmentsField: "usefulLifeMonths",
              },
              memoTemplate: "Depreciation expense recognized for {{assetTag}}",
            },
            {
              accountCode: "1510",
              side: "credit",
              amount: {
                kind: "straight_line",
                totalField: "capitalizedCostCents",
                installmentsField: "usefulLifeMonths",
              },
              memoTemplate: "Accumulated depreciation contra-asset for {{assetTag}}",
            },
          ],
        },
      ],
    },
    {
      id: "dispose_asset",
      label: "Dispose Asset",
      description:
        "Permanently retire fixed asset from active service with disposal justification.",
      from: ["active", "depreciated"],
      to: "disposed",
      allowedRoles: ["accountant", "finance_manager"],
      tone: "warning",
      requiresReason: true,
      confirmMessage: "Disposing a fixed asset is permanent and cannot be undone.",
      guards: [],
      ledgerHooks: [],
    },
    {
      id: "cancel",
      label: "Cancel Draft",
      description: "Permanently void draft fixed asset record prior to capitalization.",
      from: ["draft"],
      to: "cancelled",
      allowedRoles: ["asset_custodian", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      confirmMessage: "Cancelling a draft fixed asset record is permanent and cannot be undone.",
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
        title: "Fixed Assets",
        subtitle:
          "Manifest-driven PP&E capitalization, contra-asset depreciation, and disposal backed by double-entry GL",
        columns: [
          "assetTag",
          "assetName",
          "assetCategory",
          "inServiceDate",
          "capitalizedCostCents",
          "state",
        ],
        searchableFields: ["assetTag", "assetName", "assetCategory"],
        defaultSort: { field: "createdAt", direction: "desc" },
        metrics: [
          {
            id: "total_assets",
            label: "Total Assets",
            aggregation: "count",
            format: "integer",
          },
          {
            id: "in_service_count",
            label: "In Service",
            aggregation: "count",
            filterStates: ["active", "depreciated"],
            format: "integer",
          },
          {
            id: "capitalized_cost",
            label: "Capitalized PP&E",
            aggregation: "sum",
            field: "capitalizedCostCents",
            filterStates: ["active", "depreciated"],
            format: "money",
          },
          {
            id: "fully_depreciated_cost",
            label: "Fully Depreciated PP&E",
            aggregation: "sum",
            field: "capitalizedCostCents",
            filterStates: ["depreciated"],
            format: "money",
          },
        ],
      },
      detail: {
        titleField: "assetTag",
        subtitleField: "assetName",
        sections: [
          {
            id: "asset_identity",
            title: "Asset Profile",
            fields: ["assetTag", "assetName", "assetCategory", "inServiceDate"],
          },
          {
            id: "valuation_schedule",
            title: "Valuation & Depreciation",
            fields: ["usefulLifeMonths", "currency", "capitalizedCostCents"],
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
      hardwareBridges: ["barcode"],
      printable: true,
    },
    mobile: {
      offlineQueueableTransitions: ["dispose_asset"],
      captureModes: ["barcode", "camera"],
      cardFields: ["assetTag", "assetName", "capitalizedCostCents", "inServiceDate"],
    },
  },
});
