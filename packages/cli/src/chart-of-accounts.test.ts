import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ModuleManifest } from "@tenon/manifest-sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildConsolidatedChartOfAccounts,
  expectedAccountTypeForCode,
  findChartOfAccountsConflicts,
} from "./chart-of-accounts.js";
import { runCli } from "./commands.js";
import { DEFAULT_MODULE_MANIFESTS } from "./default-manifests.js";
import { buildScaffoldManifest } from "./scaffold.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function recorder(cwd?: string) {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  return {
    io: {
      stdout: (s: string) => stdoutLines.push(s),
      stderr: (s: string) => stderrLines.push(s),
      ...(cwd !== undefined ? { cwd } : {}),
    },
    stdoutLines,
    stderrLines,
  };
}

/** Clone of a valid scaffold manifest with its chart of accounts patched. */
function manifestWithAccounts(
  id: string,
  patch: (accounts: ModuleManifest["chartOfAccounts"]) => ModuleManifest["chartOfAccounts"],
): ModuleManifest {
  const base = buildScaffoldManifest({ id, name: "Synthetic", entityName: "Synthetic" });
  return { ...base, chartOfAccounts: patch(base.chartOfAccounts.map((a) => ({ ...a }))) };
}

const goodManifest = manifestWithAccounts("good-module", (accounts) => accounts);
// Same codes as goodManifest (1000 / 2150): renames 1000 and retypes 2150.
const conflictingManifest = manifestWithAccounts("bad-module", (accounts) =>
  accounts.map((a) => {
    if (a.code === "1000") return { ...a, name: "Cash" };
    if (a.code === "2150") return { ...a, type: "equity" as const };
    return a;
  }),
);

describe("@tenon/cli chart-of-accounts governance", () => {
  it("built-in modules consolidate into a sorted, conflict-free shared chart", () => {
    expect(DEFAULT_MODULE_MANIFESTS.length).toBeGreaterThanOrEqual(9);
    // CI guard: any module that redeclares a shared account inconsistently
    // (name, type, normal balance) or outside its code range fails here.
    expect(findChartOfAccountsConflicts(DEFAULT_MODULE_MANIFESTS)).toEqual([]);

    const accounts = buildConsolidatedChartOfAccounts(DEFAULT_MODULE_MANIFESTS);
    const codes = accounts.map((a) => a.code);
    expect(codes).toEqual([...codes].sort((a, b) => Number(a) - Number(b)));
    expect(new Set(codes).size).toBe(codes.length);

    const cash = accounts.find((a) => a.code === "1000");
    expect(cash).toMatchObject({ name: "Cash - Operating", type: "asset" });
    expect(cash?.modules).toContain("purchase-orders");
    expect(cash?.modules).toContain("sales-invoices");
    expect(cash?.modules).toEqual([...(cash?.modules ?? [])].sort());

    // Every code declared by any module appears exactly once.
    const declared = new Set(
      DEFAULT_MODULE_MANIFESTS.flatMap((m) => m.chartOfAccounts.map((a) => a.code)),
    );
    expect(new Set(codes)).toEqual(declared);
  });

  it("maps code ranges to account types per tenon convention", () => {
    expect(expectedAccountTypeForCode("1000")).toBe("asset");
    expect(expectedAccountTypeForCode("2300")).toBe("liability");
    expect(expectedAccountTypeForCode("3000")).toBe("equity");
    expect(expectedAccountTypeForCode("4000")).toBe("revenue");
    expect(expectedAccountTypeForCode("5200")).toBe("expense");
    expect(expectedAccountTypeForCode("9100")).toBe("expense");
    expect(expectedAccountTypeForCode("0100")).toBeUndefined();
  });

  it("detects name, type, and range conflicts in a synthetic manifest", () => {
    const conflicts = findChartOfAccountsConflicts([goodManifest, conflictingManifest]);
    expect(conflicts.map((c) => [c.code, c.kind])).toEqual([
      ["1000", "name"],
      ["2150", "type"],
      ["2150", "range"],
    ]);

    const nameConflict = conflicts[0];
    expect(nameConflict?.declarations).toEqual([
      { moduleId: "bad-module", name: "Cash", type: "asset", normalBalance: "debit" },
      {
        moduleId: "good-module",
        name: "Cash - Operating",
        type: "asset",
        normalBalance: "debit",
      },
    ]);
    expect(conflicts[2]?.declarations.map((d) => d.moduleId)).toEqual(["bad-module"]);

    // A redeclaration against the real built-in chart is also caught.
    const againstBuiltIns = findChartOfAccountsConflicts([
      ...DEFAULT_MODULE_MANIFESTS,
      conflictingManifest,
    ]);
    expect(againstBuiltIns.some((c) => c.code === "1000" && c.kind === "name")).toBe(true);
  });

  it("flags normal-balance disagreements", () => {
    const flipped = manifestWithAccounts("flipped-module", (accounts) =>
      accounts.map((a) => (a.code === "1000" ? { ...a, normalBalance: "credit" as const } : a)),
    );
    const conflicts = findChartOfAccountsConflicts([goodManifest, flipped]);
    expect(conflicts.map((c) => [c.code, c.kind])).toEqual([["1000", "normalBalance"]]);
  });
});

describe("@tenon/cli tenon coa", () => {
  it("prints the consolidated table for built-in modules and exits 0", async () => {
    const rec = recorder();
    expect(await runCli(["coa"], rec.io)).toBe(0);
    const out = rec.stdoutLines.join("\n");
    expect(out).toContain("Consolidated chart of accounts");
    expect(out).toContain("1000");
    expect(out).toContain("Cash - Operating");
    expect(out).toContain("No chart-of-accounts conflicts.");
    expect(rec.stderrLines).toEqual([]);
  });

  it("emits machine-readable JSON with --json", async () => {
    const rec = recorder();
    expect(await runCli(["coa", "--json"], rec.io)).toBe(0);
    const payload = JSON.parse(rec.stdoutLines.join("\n")) as {
      ok: boolean;
      moduleCount: number;
      accounts: Array<{ code: string; modules: string[] }>;
      conflicts: unknown[];
    };
    expect(payload.ok).toBe(true);
    expect(payload.moduleCount).toBe(DEFAULT_MODULE_MANIFESTS.length);
    expect(payload.conflicts).toEqual([]);
    expect(payload.accounts).toEqual(buildConsolidatedChartOfAccounts(DEFAULT_MODULE_MANIFESTS));
  });

  it("loads manifest paths and exits 1 with a clear message on conflicts", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tenon-cli-coa-"));
    tempDirs.push(dir);
    await writeFile(path.join(dir, "good.json"), JSON.stringify(goodManifest), "utf8");
    await writeFile(path.join(dir, "bad.json"), JSON.stringify(conflictingManifest), "utf8");

    const okRec = recorder(dir);
    expect(await runCli(["coa", "good.json"], okRec.io)).toBe(0);
    expect(okRec.stdoutLines.join("\n")).toContain("1 manifest file(s)");

    const textRec = recorder(dir);
    expect(await runCli(["coa", "good.json", "bad.json"], textRec.io)).toBe(1);
    const err = textRec.stderrLines.join("\n");
    expect(err).toContain("Chart-of-accounts governance FAILED: 3 conflict(s)");
    expect(err).toContain("[name] Account 1000");
    expect(err).toContain("[type] Account 2150");
    expect(err).toContain("[range] Account 2150");

    const jsonRec = recorder(dir);
    expect(await runCli(["coa", "--json", "good.json", "bad.json"], jsonRec.io)).toBe(1);
    const payload = JSON.parse(jsonRec.stdoutLines.join("\n")) as {
      ok: boolean;
      conflicts: Array<{ code: string; kind: string }>;
    };
    expect(payload.ok).toBe(false);
    expect(payload.conflicts.map((c) => `${c.code}:${c.kind}`)).toEqual([
      "1000:name",
      "2150:type",
      "2150:range",
    ]);

    const missingRec = recorder(dir);
    expect(await runCli(["coa", "missing.json"], missingRec.io)).toBe(1);
    expect(missingRec.stderrLines.join("\n")).toContain("Failed to read");

    const badFlagRec = recorder(dir);
    expect(await runCli(["coa", "--bogus"], badFlagRec.io)).toBe(1);
    expect(badFlagRec.stderrLines.join("\n")).toContain('Unknown option "--bogus"');
  });

  it("is documented in --help", async () => {
    const rec = recorder();
    expect(await runCli(["--help"], rec.io)).toBe(0);
    expect(rec.stdoutLines.join("\n")).toContain("tenon coa [<path-to-json>...] [--json]");
  });
});
