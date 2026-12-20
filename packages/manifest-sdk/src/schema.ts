import { z } from "zod";

export const IdentifierSchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9_]*$/, "Must be a valid camelCase or snake_case identifier");

export const SnakeCaseIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]*$/, "Must be lowercase alphanumeric with hyphens or underscores");

export const AccountCodeSchema = z
  .string()
  .regex(/^[0-9]{4,8}$/, "Account code must be 4 to 8 digits");

export const FieldTypeSchema = z.enum([
  "string",
  "text",
  "integer",
  "money",
  "boolean",
  "date",
  "datetime",
  "enum",
  "reference",
]);

export const FieldSurfaceHintSchema = z.enum([
  "default",
  "badge",
  "currency",
  "monospace",
  "hidden",
  "multiline",
]);

export const ComputedFieldSpecSchema = z.object({
  kind: z.literal("line_sum"),
  relation: IdentifierSchema,
  field: IdentifierSchema,
});

export const FieldDefinitionSchema = z.object({
  name: IdentifierSchema,
  label: z.string().min(1),
  type: FieldTypeSchema,
  required: z.boolean().default(false),
  readOnly: z.boolean().default(false),
  computed: ComputedFieldSpecSchema.optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  enumValues: z.array(z.string().min(1)).optional(),
  referenceTarget: z.string().min(1).optional(),
  surfaceHint: FieldSurfaceHintSchema.default("default"),
  placeholder: z.string().optional(),
  description: z.string().optional(),
});

export const LineComputedSpecSchema = z.object({
  kind: z.literal("multiply"),
  leftField: IdentifierSchema,
  rightField: IdentifierSchema,
});

export const LineFieldDefinitionSchema = z.object({
  name: IdentifierSchema,
  label: z.string().min(1),
  type: z.enum(["string", "integer", "money", "enum", "boolean"]),
  required: z.boolean().default(false),
  readOnly: z.boolean().default(false),
  enumValues: z.array(z.string().min(1)).optional(),
  computed: LineComputedSpecSchema.optional(),
  min: z.number().optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

export const RelationDefinitionSchema = z.object({
  name: IdentifierSchema,
  label: z.string().min(1),
  kind: z.enum(["line_items", "many_to_one", "one_to_many"]),
  targetEntity: z.string().min(1).optional(),
  foreignKey: IdentifierSchema.optional(),
  lineFields: z.array(LineFieldDefinitionSchema).optional(),
});

export const StateToneSchema = z.enum(["neutral", "info", "warning", "success", "danger"]);

export const StateDefinitionSchema = z.object({
  id: SnakeCaseIdSchema,
  label: z.string().min(1),
  description: z.string().optional(),
  initial: z.boolean().default(false),
  terminal: z.boolean().default(false),
  tone: StateToneSchema.default("neutral"),
  editableFields: z.array(IdentifierSchema).default([]),
  editableRelations: z.array(IdentifierSchema).default([]),
});

export const TransitionGuardSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("non_empty_lines"),
    relation: IdentifierSchema,
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal("field_present"),
    field: IdentifierSchema,
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal("field_positive"),
    field: IdentifierSchema,
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal("field_range"),
    field: IdentifierSchema,
    min: z.number().optional(),
    max: z.number().optional(),
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal("field_equals"),
    field: IdentifierSchema,
    value: z.union([z.string(), z.number(), z.boolean()]),
    message: z.string().optional(),
  }),
]);

export const LedgerAmountSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("field"),
    field: IdentifierSchema,
  }),
  z.object({
    kind: z.literal("line_sum"),
    relation: IdentifierSchema,
    field: IdentifierSchema,
  }),
  z.object({
    kind: z.literal("constant"),
    cents: z.number().int().positive(),
  }),
  /**
   * Multi-period straight-line installment of `totalField`. The installment count comes from
   * exactly one of: `installmentsField` (an integer field) OR `startField` + `endField`
   * (date fields; installments = calendar months spanned, inclusive, min 1).
   */
  z.object({
    kind: z.literal("straight_line"),
    totalField: IdentifierSchema,
    installmentsField: IdentifierSchema.optional(),
    startField: IdentifierSchema.optional(),
    endField: IdentifierSchema.optional(),
  }),
]);

export const LedgerLineTemplateSchema = z.object({
  accountCode: AccountCodeSchema,
  side: z.enum(["debit", "credit"]),
  amount: LedgerAmountSourceSchema,
  memoTemplate: z.string().optional(),
});

export const LedgerPostingHookSchema = z.object({
  id: SnakeCaseIdSchema,
  descriptionTemplate: z.string().min(1),
  postingDateField: IdentifierSchema.optional(),
  entries: z.array(LedgerLineTemplateSchema).min(2),
});

export const TransitionToneSchema = z.enum([
  "primary",
  "secondary",
  "success",
  "warning",
  "danger",
]);

export const TransitionScheduleSchema = z.object({
  cadence: z.literal("monthly"),
  completesTo: SnakeCaseIdSchema.optional(),
});

export const TransitionDefinitionSchema = z.object({
  id: SnakeCaseIdSchema,
  label: z.string().min(1),
  description: z.string().optional(),
  from: z.array(SnakeCaseIdSchema).min(1),
  to: SnakeCaseIdSchema,
  allowedRoles: z.array(SnakeCaseIdSchema).min(1),
  tone: TransitionToneSchema.default("primary"),
  requiresReason: z.boolean().default(false),
  requiresApprovalDiff: z.boolean().default(false),
  confirmMessage: z.string().optional(),
  guards: z.array(TransitionGuardSchema).default([]),
  ledgerHooks: z.array(LedgerPostingHookSchema).default([]),
  schedule: TransitionScheduleSchema.optional(),
});

export const AccountTypeSchema = z.enum(["asset", "liability", "equity", "revenue", "expense"]);

export const AccountDefinitionSchema = z.object({
  code: AccountCodeSchema,
  name: z.string().min(1),
  type: AccountTypeSchema,
  normalBalance: z.enum(["debit", "credit"]),
});

export const RolePermissionSchema = z.enum(["read", "create", "update", "transition"]);

export const RoleDefinitionSchema = z.object({
  id: SnakeCaseIdSchema,
  label: z.string().min(1),
  permissions: z.array(RolePermissionSchema).min(1),
});

export const UiPrimitiveSchema = z.enum([
  "CollectionView",
  "RecordDetail",
  "StateActionBar",
  "LineItemEditor",
  "DiffApprovalCard",
  "CaptureInput",
  "MetricStrip",
  "AuditTimeline",
]);

export const MetricDefinitionSchema = z.object({
  id: SnakeCaseIdSchema,
  label: z.string().min(1),
  aggregation: z.enum(["count", "sum"]),
  field: IdentifierSchema.optional(),
  filterStates: z.array(SnakeCaseIdSchema).optional(),
  format: z.enum(["integer", "money"]).default("integer"),
});

export const DetailSectionSchema = z.object({
  id: SnakeCaseIdSchema,
  title: z.string().min(1),
  fields: z.array(IdentifierSchema).min(1),
});

export const WebSurfaceHintSchema = z.object({
  primitives: z.array(UiPrimitiveSchema).min(1),
  collection: z.object({
    title: z.string().min(1),
    subtitle: z.string().optional(),
    columns: z.array(z.string().min(1)).min(1),
    searchableFields: z.array(IdentifierSchema).default([]),
    defaultSort: z
      .object({
        field: z.string().min(1),
        direction: z.enum(["asc", "desc"]),
      })
      .optional(),
    metrics: z.array(MetricDefinitionSchema).default([]),
  }),
  detail: z.object({
    titleField: IdentifierSchema,
    subtitleField: IdentifierSchema.optional(),
    sections: z.array(DetailSectionSchema).min(1),
    lineItemRelation: IdentifierSchema.optional(),
    showAuditTimeline: z.boolean().default(true),
    showDiffApproval: z.boolean().default(true),
    showCaptureInput: z.boolean().default(false),
  }),
});

export const DesktopSurfaceHintSchema = z.object({
  shortcuts: z.record(z.string(), z.string()).optional(),
  hardwareBridges: z.array(z.enum(["barcode", "scale", "receipt_printer"])).optional(),
  printable: z.boolean().default(false),
});

export const MobileSurfaceHintSchema = z.object({
  offlineQueueableTransitions: z.array(SnakeCaseIdSchema).default([]),
  captureModes: z.array(z.enum(["camera", "barcode", "voice", "signature"])).default([]),
  cardFields: z.array(IdentifierSchema).default([]),
});

export const SurfaceHintsSchema = z.object({
  web: WebSurfaceHintSchema,
  desktop: DesktopSurfaceHintSchema.optional(),
  mobile: MobileSurfaceHintSchema.optional(),
});

type StraightLineSourceInput = Extract<
  z.infer<typeof LedgerAmountSourceSchema>,
  { kind: "straight_line" }
>;

function validateStraightLineSource(
  source: StraightLineSourceInput,
  fieldMap: ReadonlyMap<string, FieldDefinition>,
): Array<{ key: string; message: string }> {
  const issues: Array<{ key: string; message: string }> = [];
  const expectType = (
    key: "totalField" | "installmentsField" | "startField" | "endField",
    allowed: readonly FieldType[],
  ): void => {
    const name = source[key];
    if (name === undefined) return;
    const field = fieldMap.get(name);
    if (!field) {
      issues.push({
        key,
        message: `Ledger straight_line ${key} references unknown field "${name}"`,
      });
    } else if (!allowed.includes(field.type)) {
      issues.push({
        key,
        message: `Ledger straight_line ${key} "${name}" must be a field of type ${allowed.join(" or ")} (got ${field.type})`,
      });
    }
  };

  expectType("totalField", ["money", "integer"]);
  expectType("installmentsField", ["integer"]);
  expectType("startField", ["date", "datetime"]);
  expectType("endField", ["date", "datetime"]);

  const hasInstallments = source.installmentsField !== undefined;
  const hasStart = source.startField !== undefined;
  const hasEnd = source.endField !== undefined;
  if (hasInstallments && (hasStart || hasEnd)) {
    issues.push({
      key: "installmentsField",
      message:
        "Ledger straight_line must set exactly one of installmentsField OR startField+endField, not both",
    });
  } else if (!hasInstallments && !hasStart && !hasEnd) {
    issues.push({
      key: "installmentsField",
      message: "Ledger straight_line must set installmentsField OR both startField and endField",
    });
  } else if (!hasInstallments && hasStart !== hasEnd) {
    issues.push({
      key: hasStart ? "endField" : "startField",
      message: "Ledger straight_line startField and endField must be set together",
    });
  }
  return issues;
}

const BUILTIN_RECORD_COLUMNS = new Set(["id", "state", "version", "createdAt", "updatedAt"]);

export const ModuleManifestSchema = z
  .object({
    id: SnakeCaseIdSchema,
    name: z.string().min(1),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, "Version must be semver (e.g. 1.0.0)"),
    description: z.string().min(1),
    entityName: z.string().min(1),
    tableName: z.string().regex(/^[a-z][a-z0-9_]*$/, "Table name must be lowercase snake_case"),
    fields: z.array(FieldDefinitionSchema).min(1),
    relations: z.array(RelationDefinitionSchema).default([]),
    states: z.array(StateDefinitionSchema).min(1),
    transitions: z.array(TransitionDefinitionSchema).min(1),
    roles: z.array(RoleDefinitionSchema).min(1),
    chartOfAccounts: z.array(AccountDefinitionSchema).default([]),
    surfaces: SurfaceHintsSchema,
  })
  .superRefine((manifest, ctx) => {
    const fieldMap = new Map<string, FieldDefinition>();
    for (const [idx, field] of manifest.fields.entries()) {
      if (fieldMap.has(field.name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fields", idx, "name"],
          message: `Duplicate field name "${field.name}"`,
        });
      }
      fieldMap.set(field.name, field);

      if (field.type === "enum" && (!field.enumValues || field.enumValues.length === 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fields", idx, "enumValues"],
          message: `Enum field "${field.name}" must specify at least one enum value`,
        });
      }
    }

    const relationMap = new Map<string, RelationDefinition>();
    for (const [idx, rel] of manifest.relations.entries()) {
      if (relationMap.has(rel.name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["relations", idx, "name"],
          message: `Duplicate relation name "${rel.name}"`,
        });
      }
      relationMap.set(rel.name, rel);

      if (rel.kind === "line_items") {
        if (!rel.lineFields || rel.lineFields.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["relations", idx, "lineFields"],
            message: `Line items relation "${rel.name}" must define lineFields`,
          });
        } else {
          const lineFieldNames = new Set<string>();
          for (const [lfIdx, lf] of rel.lineFields.entries()) {
            if (lineFieldNames.has(lf.name)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["relations", idx, "lineFields", lfIdx, "name"],
                message: `Duplicate line field "${lf.name}" in relation "${rel.name}"`,
              });
            }
            lineFieldNames.add(lf.name);
          }
          for (const [lfIdx, lf] of rel.lineFields.entries()) {
            if (lf.computed) {
              if (!lineFieldNames.has(lf.computed.leftField)) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["relations", idx, "lineFields", lfIdx, "computed", "leftField"],
                  message: `Unknown line field "${lf.computed.leftField}"`,
                });
              }
              if (!lineFieldNames.has(lf.computed.rightField)) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["relations", idx, "lineFields", lfIdx, "computed", "rightField"],
                  message: `Unknown line field "${lf.computed.rightField}"`,
                });
              }
            }
          }
        }
      }
    }

    // Validate computed fields on record
    for (const [idx, field] of manifest.fields.entries()) {
      if (field.computed?.kind === "line_sum") {
        const rel = relationMap.get(field.computed.relation);
        if (!rel || rel.kind !== "line_items") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["fields", idx, "computed", "relation"],
            message: `Computed field "${field.name}" references unknown line_items relation "${field.computed.relation}"`,
          });
        } else if (!rel.lineFields?.some((lf) => lf.name === field.computed?.field)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["fields", idx, "computed", "field"],
            message: `Computed field "${field.name}" references unknown line field "${field.computed.field}"`,
          });
        }
      }
    }

    // Validate states
    const stateMap = new Map<string, StateDefinition>();
    let initialCount = 0;
    for (const [idx, state] of manifest.states.entries()) {
      if (stateMap.has(state.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["states", idx, "id"],
          message: `Duplicate state id "${state.id}"`,
        });
      }
      stateMap.set(state.id, state);
      if (state.initial) initialCount += 1;

      if (
        state.terminal &&
        (state.editableFields.length > 0 || state.editableRelations.length > 0)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["states", idx],
          message: `Terminal state "${state.id}" cannot declare editable fields or relations`,
        });
      }

      for (const f of state.editableFields) {
        if (!fieldMap.has(f)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["states", idx, "editableFields"],
            message: `State "${state.id}" references unknown field "${f}"`,
          });
        }
      }
      for (const r of state.editableRelations) {
        if (!relationMap.has(r)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["states", idx, "editableRelations"],
            message: `State "${state.id}" references unknown relation "${r}"`,
          });
        }
      }
    }

    if (initialCount !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["states"],
        message: `Manifest must have exactly 1 initial state (found ${initialCount})`,
      });
    }

    // Validate roles
    const roleIds = new Set<string>();
    for (const [idx, role] of manifest.roles.entries()) {
      if (roleIds.has(role.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["roles", idx, "id"],
          message: `Duplicate role id "${role.id}"`,
        });
      }
      roleIds.add(role.id);
    }

    // Validate accounts
    const accountCodes = new Set<string>();
    for (const [idx, acct] of manifest.chartOfAccounts.entries()) {
      if (accountCodes.has(acct.code)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["chartOfAccounts", idx, "code"],
          message: `Duplicate account code "${acct.code}"`,
        });
      }
      accountCodes.add(acct.code);
    }

    // Validate transitions
    const transitionIds = new Set<string>();
    for (const [idx, tr] of manifest.transitions.entries()) {
      if (transitionIds.has(tr.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["transitions", idx, "id"],
          message: `Duplicate transition id "${tr.id}"`,
        });
      }
      transitionIds.add(tr.id);

      for (const fromState of tr.from) {
        const s = stateMap.get(fromState);
        if (!s) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "from"],
            message: `Transition "${tr.id}" references unknown source state "${fromState}"`,
          });
        } else if (s.terminal) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "from"],
            message: `Transition "${tr.id}" cannot originate from terminal state "${fromState}"`,
          });
        }
      }

      if (!stateMap.has(tr.to)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["transitions", idx, "to"],
          message: `Transition "${tr.id}" references unknown target state "${tr.to}"`,
        });
      }

      if (tr.schedule) {
        if (!tr.from.includes(tr.to)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "schedule"],
            message: `Scheduled transition "${tr.id}" must be a self-loop: "from" must include its "to" state "${tr.to}"`,
          });
        }
        const completesTo = tr.schedule.completesTo;
        if (completesTo !== undefined && !stateMap.has(completesTo)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "schedule", "completesTo"],
            message: `Scheduled transition "${tr.id}" references unknown completesTo state "${completesTo}"`,
          });
        }
      }

      for (const role of tr.allowedRoles) {
        if (!roleIds.has(role)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "allowedRoles"],
            message: `Transition "${tr.id}" references undeclared role "${role}"`,
          });
        }
      }

      for (const [gIdx, guard] of tr.guards.entries()) {
        if (guard.type === "non_empty_lines") {
          const rel = relationMap.get(guard.relation);
          if (!rel || rel.kind !== "line_items") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["transitions", idx, "guards", gIdx, "relation"],
              message: `Guard references unknown line_items relation "${guard.relation}"`,
            });
          }
        } else if (!fieldMap.has(guard.field)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "guards", gIdx, "field"],
            message: `Guard references unknown field "${guard.field}"`,
          });
        }
      }

      for (const [hIdx, hook] of tr.ledgerHooks.entries()) {
        const hasDebit = hook.entries.some((e) => e.side === "debit");
        const hasCredit = hook.entries.some((e) => e.side === "credit");
        if (!hasDebit || !hasCredit) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "ledgerHooks", hIdx, "entries"],
            message: `Ledger hook "${hook.id}" must contain at least one debit and one credit line`,
          });
        }
        if (hook.postingDateField && !fieldMap.has(hook.postingDateField)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["transitions", idx, "ledgerHooks", hIdx, "postingDateField"],
            message: `Unknown postingDateField "${hook.postingDateField}"`,
          });
        }
        for (const [eIdx, entry] of hook.entries.entries()) {
          if (accountCodes.size > 0 && !accountCodes.has(entry.accountCode)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["transitions", idx, "ledgerHooks", hIdx, "entries", eIdx, "accountCode"],
              message: `Ledger entry references undeclared account code "${entry.accountCode}"`,
            });
          }
          if (entry.amount.kind === "field" && !fieldMap.has(entry.amount.field)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["transitions", idx, "ledgerHooks", hIdx, "entries", eIdx, "amount"],
              message: `Ledger amount references unknown field "${entry.amount.field}"`,
            });
          }
          if (entry.amount.kind === "straight_line") {
            const amountPath = ["transitions", idx, "ledgerHooks", hIdx, "entries", eIdx, "amount"];
            for (const issue of validateStraightLineSource(entry.amount, fieldMap)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [...amountPath, issue.key],
                message: issue.message,
              });
            }
          }
          if (entry.amount.kind === "line_sum") {
            const amountField = entry.amount.field;
            const rel = relationMap.get(entry.amount.relation);
            if (!rel || !rel.lineFields?.some((lf) => lf.name === amountField)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["transitions", idx, "ledgerHooks", hIdx, "entries", eIdx, "amount"],
                message: "Ledger line_sum references unknown relation/field",
              });
            }
          }
        }
      }
    }

    // Validate web surface hints
    const { web } = manifest.surfaces;
    for (const col of web.collection.columns) {
      if (!BUILTIN_RECORD_COLUMNS.has(col) && !fieldMap.has(col)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["surfaces", "web", "collection", "columns"],
          message: `Collection column "${col}" is not a declared field or built-in column`,
        });
      }
    }
    if (!fieldMap.has(web.detail.titleField)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["surfaces", "web", "detail", "titleField"],
        message: `Detail titleField "${web.detail.titleField}" is not a declared field`,
      });
    }
    if (web.detail.subtitleField && !fieldMap.has(web.detail.subtitleField)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["surfaces", "web", "detail", "subtitleField"],
        message: `Detail subtitleField "${web.detail.subtitleField}" is not a declared field`,
      });
    }
    for (const [sIdx, section] of web.detail.sections.entries()) {
      for (const f of section.fields) {
        if (!fieldMap.has(f)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["surfaces", "web", "detail", "sections", sIdx, "fields"],
            message: `Detail section "${section.id}" references unknown field "${f}"`,
          });
        }
      }
    }
    if (web.detail.lineItemRelation && !relationMap.has(web.detail.lineItemRelation)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["surfaces", "web", "detail", "lineItemRelation"],
        message: `Unknown lineItemRelation "${web.detail.lineItemRelation}"`,
      });
    }
  });

export type FieldType = z.infer<typeof FieldTypeSchema>;
export type FieldDefinition = z.infer<typeof FieldDefinitionSchema>;
export type LineFieldDefinition = z.infer<typeof LineFieldDefinitionSchema>;
export type RelationDefinition = z.infer<typeof RelationDefinitionSchema>;
export type StateTone = z.infer<typeof StateToneSchema>;
export type StateDefinition = z.infer<typeof StateDefinitionSchema>;
export type TransitionGuard = z.infer<typeof TransitionGuardSchema>;
export type LedgerAmountSource = z.infer<typeof LedgerAmountSourceSchema>;
export type LedgerLineTemplate = z.infer<typeof LedgerLineTemplateSchema>;
export type LedgerPostingHook = z.infer<typeof LedgerPostingHookSchema>;
export type TransitionSchedule = z.infer<typeof TransitionScheduleSchema>;
export type StraightLineAmountSource = Extract<LedgerAmountSource, { kind: "straight_line" }>;
export type TransitionTone = z.infer<typeof TransitionToneSchema>;
export type TransitionDefinition = z.infer<typeof TransitionDefinitionSchema>;
export type AccountType = z.infer<typeof AccountTypeSchema>;
export type AccountDefinition = z.infer<typeof AccountDefinitionSchema>;
export type RolePermission = z.infer<typeof RolePermissionSchema>;
export type RoleDefinition = z.infer<typeof RoleDefinitionSchema>;
export type UiPrimitive = z.infer<typeof UiPrimitiveSchema>;
export type MetricDefinition = z.infer<typeof MetricDefinitionSchema>;
export type DetailSection = z.infer<typeof DetailSectionSchema>;
export type SurfaceHints = z.infer<typeof SurfaceHintsSchema>;
export type ModuleManifest = z.infer<typeof ModuleManifestSchema>;
export type ModuleManifestInput = z.input<typeof ModuleManifestSchema>;
