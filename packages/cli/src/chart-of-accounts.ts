import type { AccountType, ModuleManifest } from "@tenon/manifest-sdk";

/**
 * Consolidated Chart-of-Accounts governance (see ADR 0005: modules share a
 * single ledger chart of accounts, so every module that declares an account
 * code must agree on what that code means).
 */

export type NormalBalance = "debit" | "credit";

export interface ConsolidatedAccount {
  code: string;
  name: string;
  type: AccountType;
  normalBalance: NormalBalance;
  /** Ids of every module declaring this code, sorted. */
  modules: string[];
}

export interface ChartOfAccountsDeclaration {
  moduleId: string;
  name: string;
  type: AccountType;
  normalBalance: NormalBalance;
}

export type ChartOfAccountsConflictKind = "name" | "type" | "normalBalance" | "range";

export interface ChartOfAccountsConflict {
  code: string;
  kind: ChartOfAccountsConflictKind;
  message: string;
  declarations: ChartOfAccountsDeclaration[];
}

/**
 * Tenon account-code range convention, keyed by the leading digit:
 * 1xxx asset, 2xxx liability, 3xxx equity, 4xxx revenue, 5xxx-9xxx expense.
 */
export function expectedAccountTypeForCode(code: string): AccountType | undefined {
  const lead = code.charAt(0);
  switch (lead) {
    case "1":
      return "asset";
    case "2":
      return "liability";
    case "3":
      return "equity";
    case "4":
      return "revenue";
    case "5":
    case "6":
    case "7":
    case "8":
    case "9":
      return "expense";
    default:
      return undefined;
  }
}

function compareCodes(a: string, b: string): number {
  // Numeric codes of differing length (4-8 digits) sort by value, then lexically.
  const diff = Number(a) - Number(b);
  if (diff !== 0 && Number.isFinite(diff)) return diff;
  return a < b ? -1 : a > b ? 1 : 0;
}

function collectDeclarations(
  manifests: readonly ModuleManifest[],
): Map<string, ChartOfAccountsDeclaration[]> {
  const byCode = new Map<string, ChartOfAccountsDeclaration[]>();
  for (const manifest of manifests) {
    for (const account of manifest.chartOfAccounts) {
      const list = byCode.get(account.code) ?? [];
      list.push({
        moduleId: manifest.id,
        name: account.name,
        type: account.type,
        normalBalance: account.normalBalance,
      });
      byCode.set(account.code, list);
    }
  }
  for (const list of byCode.values()) {
    list.sort((a, b) => (a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0));
  }
  return byCode;
}

/**
 * Merges every manifest's `chartOfAccounts` into one list sorted by code.
 * When declarations disagree, the first declaration (by module id) wins for
 * `name` / `type` / `normalBalance`; use `findChartOfAccountsConflicts` to
 * detect that situation.
 */
export function buildConsolidatedChartOfAccounts(
  manifests: readonly ModuleManifest[],
): ConsolidatedAccount[] {
  const byCode = collectDeclarations(manifests);
  const result: ConsolidatedAccount[] = [];
  for (const [code, declarations] of byCode) {
    const first = declarations[0];
    if (first === undefined) continue;
    result.push({
      code,
      name: first.name,
      type: first.type,
      normalBalance: first.normalBalance,
      modules: [...new Set(declarations.map((d) => d.moduleId))].sort(),
    });
  }
  return result.sort((a, b) => compareCodes(a.code, b.code));
}

/**
 * Returns every governance violation in the consolidated chart of accounts:
 * - `name` / `type` / `normalBalance`: the same code is declared differently
 *   by two or more modules.
 * - `range`: a declared type does not match the code-range convention
 *   (see `expectedAccountTypeForCode`).
 * Sorted by code, then kind.
 */
export function findChartOfAccountsConflicts(
  manifests: readonly ModuleManifest[],
): ChartOfAccountsConflict[] {
  const byCode = collectDeclarations(manifests);
  const conflicts: ChartOfAccountsConflict[] = [];

  for (const [code, declarations] of byCode) {
    const distinct = (pick: (d: ChartOfAccountsDeclaration) => string): string[] => [
      ...new Set(declarations.map(pick)),
    ];

    const names = distinct((d) => d.name);
    if (names.length > 1) {
      conflicts.push({
        code,
        kind: "name",
        message: `Account ${code} is declared with ${names.length} different names: ${names.map((n) => `"${n}"`).join(", ")}`,
        declarations,
      });
    }

    const types = distinct((d) => d.type);
    if (types.length > 1) {
      conflicts.push({
        code,
        kind: "type",
        message: `Account ${code} is declared with ${types.length} different types: ${types.join(", ")}`,
        declarations,
      });
    }

    const balances = distinct((d) => d.normalBalance);
    if (balances.length > 1) {
      conflicts.push({
        code,
        kind: "normalBalance",
        message: `Account ${code} is declared with conflicting normal balances: ${balances.join(", ")}`,
        declarations,
      });
    }

    const expected = expectedAccountTypeForCode(code);
    const outOfRange = declarations.filter((d) => expected !== undefined && d.type !== expected);
    if (outOfRange.length > 0) {
      conflicts.push({
        code,
        kind: "range",
        message: `Account ${code} is in the ${code.charAt(0)}xxx (${expected}) range but declared as ${[...new Set(outOfRange.map((d) => d.type))].join(", ")}`,
        declarations: outOfRange,
      });
    }
  }

  const kindOrder: Record<ChartOfAccountsConflictKind, number> = {
    name: 0,
    type: 1,
    normalBalance: 2,
    range: 3,
  };
  return conflicts.sort(
    (a, b) => compareCodes(a.code, b.code) || kindOrder[a.kind] - kindOrder[b.kind],
  );
}

/** Renders the consolidated chart as a fixed-width text table. */
export function formatChartOfAccountsTable(accounts: readonly ConsolidatedAccount[]): string {
  if (accounts.length === 0) {
    return "No accounts declared.";
  }
  const header = ["CODE", "TYPE", "BALANCE", "NAME", "MODULES"];
  const rows = accounts.map((a) => [a.code, a.type, a.normalBalance, a.name, a.modules.join(", ")]);
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => (row[i] ?? "").length)),
  );
  const render = (cells: readonly string[]): string =>
    cells
      .map((cell, i) => (i === cells.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
      .join("  ");
  return [render(header), render(widths.map((w) => "-".repeat(w))), ...rows.map(render)].join("\n");
}

/** Renders conflicts as human-readable lines, one block per conflict. */
export function formatChartOfAccountsConflicts(
  conflicts: readonly ChartOfAccountsConflict[],
): string {
  const lines: string[] = [];
  for (const conflict of conflicts) {
    lines.push(`  - [${conflict.kind}] ${conflict.message}`);
    for (const d of conflict.declarations) {
      lines.push(`      ${d.moduleId}: "${d.name}" (${d.type}, ${d.normalBalance})`);
    }
  }
  return lines.join("\n");
}
