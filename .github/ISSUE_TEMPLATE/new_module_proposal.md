---
name: New Module Proposal
about: Propose a new declarative 5-file vertical ERP module (ModuleManifest spec)
title: "[Module Proposal]: "
labels: ["module-proposal", "enhancement"]
assignees: []
---

## Module Identity

Every vertical module in **tenon** is an isolated 5-file declarative slice (`packages/modules/<module-id>/`) with zero custom SQL migrations, zero HTTP handlers, and zero bespoke UI screens (see [ADR-0002](../../docs/adr/0002-declarative-module-manifest-contract.md) and [ADR-0005](../../docs/adr/0005-multi-module-vertical-factory.md)).

- **Module ID (`kebab-case`):** (e.g., `customer-refunds`)
- **Display Name:** (e.g., `Customer Refunds`)
- **Entity Name (`PascalCase`):** (e.g., `CustomerRefund`)
- **Table Name (`snake_case`):** (e.g., `customer_refunds`)
- **Business Domain & Goal:** Brief summary of the workflow this module automates.

## Fields & Line Items (`fields` / `relations`)

List header fields and any `line_items` relation fields (use safe integer cents `money` for currency amounts):

| Field Name | Type (`string`, `money`, `integer`, `date`, `enum`, `text`, `reference`) | Required | Read-Only / Computed | Notes |
| --- | --- | --- | --- | --- |
| `documentNumber` | `string` | Yes | No | Monospace identifier |
| `totalAmountCents` | `money` | Yes | `line_sum(items.lineTotalCents)` | Safe integer cents |

**Line Items Relation (optional):**

| Line Field Name | Type | Required | Computed | Notes |
| --- | --- | --- | --- | --- |
| `description` | `string` | Yes | No | Line item description |
| `quantity` | `integer` | Yes | No | `min: 1` |
| `unitPriceCents` | `money` | Yes | No | `min: 1` |
| `lineTotalCents` | `money` | Yes | `multiply(quantity, unitPriceCents)` | Safe integer cents |

## State Machine (`states` & `transitions`)

### States

| State ID | Initial? | Terminal? | Editable Fields / Lines? | Tone (`neutral`, `info`, `warning`, `success`, `danger`) |
| --- | --- | --- | --- | --- |
| `draft` | Yes | No | Yes | `neutral` |
| `approved` | No | No | No | `info` |
| `posted` | No | Yes | No | `success` |
| `cancelled` | No | Yes | No | `danger` |

### Transitions

| Transition ID | From State(s) | To State | Allowed Roles | Guards (`non_empty_lines`, `field_positive`, etc.) | Approval Diff / Reason? |
| --- | --- | --- | --- | --- | --- |
| `approve` | `draft` | `approved` | `finance_manager` | `non_empty_lines`, `field_positive` | `requiresApprovalDiff: true` |
| `post` | `approved` | `posted` | `accountant`, `finance_manager` | `field_positive` | Triggers Ledger Hook |
| `cancel` | `draft`, `approved` | `cancelled` | `finance_manager` | None | `requiresReason: true` |

## RBAC Roles (`roles`)

| Role ID | `read` | `create` | `update` | `transition` | Responsibility |
| --- | --- | --- | --- | --- | --- |
| `preparer` | Yes | Yes | Yes | Selected | Drafts records |
| `finance_manager` | Yes | Yes | Yes | All | Approves & settles |

## Chart of Accounts & Balanced Double-Entry Ledger Hooks

Follow canonical account numbering (`1xxx` Assets / Contra-Assets, `2xxx` Liabilities, `3xxx` Equity, `4xxx` Revenue, `5xxx`–`6xxx` Expenses) and reuse existing shared accounts where applicable (e.g., `1000 Cash - Operating`).

### Accounts Declared

| Code | Account Name | Type (`asset`, `liability`, `equity`, `revenue`, `expense`) | Normal Balance (`debit`, `credit`) | Existing or New? |
| --- | --- | --- | --- | --- |
| `1000` | Cash - Operating | `asset` | `debit` | Existing |

### Balanced `DR` / `CR` Ledger Hooks

Every ledger hook MUST balance (`SUM(DR) === SUM(CR)` in safe integer cents):

| Transition ID | Debit Account (`DR`) | Credit Account (`CR`) | Amount Field (`*Cents`) | Description |
| --- | --- | --- | --- | --- |
| `post` | `XXXX` | `YYYY` | `totalAmountCents` | Brief accounting rationale |

## Multi-Surface Hints (Optional)

- **Web (`apps/web`):** Key KPI metrics, table columns, searchable fields.
- **Desktop (`apps/desktop`):** Hardware bridges needed, if any (`barcode`, `scale`, `printer`).
- **Mobile (`apps/mobile`):** Field capture modes needed, if any (`barcode`, `camera`, `gps`).

## Isolation & Verification Checklist

- [ ] Can be implemented purely as an isolated 5-file slice (`packages/modules/<id>/`) with **zero** custom SQL tables, **zero** cross-module imports, and **zero** custom HTTP/UI code.
- [ ] All ledger hooks produce balanced double-entry postings that preserve `Assets === Liabilities + Equity + Net Income`.
- [ ] Will include a Vitest suite with happy-path lifecycle tests, RBAC/period-lock assertions, and a seeded `runModuleFuzzSuite()` run (`bun run tenon scaffold <id>`).
