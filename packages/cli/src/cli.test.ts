import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModuleManifestSchema } from "@tenon/manifest-sdk";
import { runModuleFuzzSuite } from "@tenon/sim-harness";
import { afterEach, describe, expect, it } from "vitest";
import { formatModuleSummary, runCli, validateManifestJson } from "./commands.js";
import { buildScaffoldManifest, scaffoldModuleSlice } from "./scaffold.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createIoRecorder(cwd?: string): {
  io: { stdout: (s: string) => void; stderr: (s: string) => void; cwd?: string };
  stdoutLines: string[];
  stderrLines: string[];
} {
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

describe("@tenon/cli scaffoldModuleSlice", () => {
  it("generates all 5 files, passes ModuleManifestSchema, and passes runModuleFuzzSuite", async () => {
    const tmpRoot = await makeTempDir("tenon-cli-scaffold-");
    const targetDir = path.join(tmpRoot, "expense-claims");

    const result = await scaffoldModuleSlice({
      targetDir,
      id: "expense-claims",
      name: "Expense Claims",
      entityName: "ExpenseClaim",
      description: "Employee expense reimbursement workflow with GL accrual and cash settlement.",
    });

    expect(result.files).toHaveLength(5);

    const expectedRelFiles = [
      "package.json",
      path.join("src", "manifest.ts"),
      path.join("src", "seed.ts"),
      path.join("src", "index.ts"),
      path.join("src", "expense-claims.invariants.test.ts"),
    ];

    for (const relPath of expectedRelFiles) {
      const absPath = path.join(targetDir, relPath);
      expect(result.files).toContain(absPath);
      const info = await stat(absPath);
      expect(info.isFile()).toBe(true);
    }

    const pkgContent = JSON.parse(await readFile(path.join(targetDir, "package.json"), "utf8")) as {
      name?: string;
    };
    expect(pkgContent.name).toBe("@tenon/module-expense-claims");

    const manifestTs = await readFile(path.join(targetDir, "src", "manifest.ts"), "utf8");
    expect(manifestTs).toContain("export const expenseClaimsManifest: ModuleManifest");

    const parsedManifest = ModuleManifestSchema.parse(result.manifest);
    expect(parsedManifest.id).toBe("expense-claims");
    expect(parsedManifest.tableName).toBe("expense_claims");
    expect(parsedManifest.roles.length).toBeGreaterThanOrEqual(3);
    expect(parsedManifest.states.length).toBeGreaterThanOrEqual(4);
    expect(parsedManifest.transitions.some((tr) => tr.ledgerHooks.length > 0)).toBe(true);
    expect(parsedManifest.surfaces.web.primitives.length).toBeGreaterThan(0);
    expect(parsedManifest.surfaces.desktop).toBeDefined();
    expect(parsedManifest.surfaces.mobile).toBeDefined();

    const fuzzSummary = await runModuleFuzzSuite(parsedManifest, {
      numRuns: 15,
      maxCommandsPerRun: 12,
    });

    expect(fuzzSummary.runsExecuted).toBe(15);
    expect(fuzzSummary.totalCommandsExecuted).toBeGreaterThan(60);
    expect(fuzzSummary.rbacDenialsVerified).toBeGreaterThan(0);
    expect(fuzzSummary.invalidTransitionsBlocked).toBeGreaterThan(0);
  });

  it("rejects non-kebab-case module ids and non-PascalCase entity names", async () => {
    const tmpRoot = await makeTempDir("tenon-cli-invalid-");

    await expect(
      scaffoldModuleSlice({
        targetDir: path.join(tmpRoot, "bad-id"),
        id: "ExpenseClaims",
        name: "Expense Claims",
        entityName: "ExpenseClaim",
      }),
    ).rejects.toThrow(/kebab-case/i);

    await expect(
      scaffoldModuleSlice({
        targetDir: path.join(tmpRoot, "bad-id-underscore"),
        id: "expense_claims",
        name: "Expense Claims",
        entityName: "ExpenseClaim",
      }),
    ).rejects.toThrow(/kebab-case/i);

    await expect(
      scaffoldModuleSlice({
        targetDir: path.join(tmpRoot, "bad-entity"),
        id: "expense-claims",
        name: "Expense Claims",
        entityName: "expenseClaim",
      }),
    ).rejects.toThrow(/PascalCase/i);
  });
});

describe("@tenon/cli validateManifestJson and formatModuleSummary", () => {
  it("validates a well-formed manifest JSON and formats a concise summary", () => {
    const manifest = buildScaffoldManifest({
      id: "work-orders",
      name: "Work Orders",
      entityName: "WorkOrder",
    });

    const validation = validateManifestJson(JSON.stringify(manifest));
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    const summary = formatModuleSummary([validation.manifest]);
    expect(summary).toContain("work-orders");
    expect(summary).toContain("Work Orders");
    expect(summary).toContain("WorkOrder");
    expect(summary).toContain("surfaces=web,desktop,mobile");
    expect(formatModuleSummary([])).toContain("No modules");
  });

  it("catches invalid JSON and malformed manifests with exact path diagnostics", () => {
    const syntaxResult = validateManifestJson("{not valid json");
    expect(syntaxResult.ok).toBe(false);
    if (!syntaxResult.ok) {
      expect(syntaxResult.errors[0]?.path).toBe("$");
      expect(syntaxResult.errors[0]?.message).toContain("Invalid JSON");
    }

    const base = buildScaffoldManifest({
      id: "vendor-returns",
      name: "Vendor Returns",
      entityName: "VendorReturn",
    });

    const broken = structuredClone(base);
    broken.version = "v1";
    const firstTransition = broken.transitions[0];
    if (firstTransition) {
      firstTransition.to = "nonexistent_state";
      firstTransition.allowedRoles = ["ghost_role"];
    }
    const terminalState = broken.states.find((s) => s.terminal);
    if (terminalState) {
      terminalState.editableFields = ["notes"];
    }

    const result = validateManifestJson(JSON.stringify(broken));
    expect(result.ok).toBe(false);
    if (result.ok) return;

    const paths = result.errors.map((e) => e.path);
    expect(paths).toContain("version");
    expect(paths).toContain("transitions.0.to");
    expect(paths).toContain("transitions.0.allowedRoles");
    const terminalStateIdx = broken.states.findIndex((s) => s.terminal);
    expect(paths).toContain(`states.${terminalStateIdx}`);
  });
});

describe("@tenon/cli runCli", () => {
  it("supports help and rejects unknown commands", async () => {
    const helpRec = createIoRecorder();
    expect(await runCli(["help"], helpRec.io)).toBe(0);
    expect(helpRec.stdoutLines.join("\n")).toContain("Usage:");

    const flagHelpRec = createIoRecorder();
    expect(await runCli(["--help"], flagHelpRec.io)).toBe(0);
    expect(flagHelpRec.stdoutLines.join("\n")).toContain("tenon validate");

    const unknownRec = createIoRecorder();
    expect(await runCli(["does-not-exist"], unknownRec.io)).toBe(1);
    expect(unknownRec.stderrLines.join("\n")).toContain("Unknown command");
  });

  it("runs validate, scaffold, and fuzz subcommands with proper exit codes", async () => {
    const tmpRoot = await makeTempDir("tenon-cli-run-");
    const manifest = buildScaffoldManifest({
      id: "asset-transfers",
      name: "Asset Transfers",
      entityName: "AssetTransfer",
    });

    const validJsonPath = path.join(tmpRoot, "valid-manifest.json");
    const invalidJsonPath = path.join(tmpRoot, "invalid-manifest.json");
    await writeFile(validJsonPath, JSON.stringify(manifest, null, 2), "utf8");
    await writeFile(
      invalidJsonPath,
      JSON.stringify({ ...manifest, id: "BAD_ID", version: "nope" }),
      "utf8",
    );

    // validate: valid -> 0
    const validateOk = createIoRecorder(tmpRoot);
    expect(await runCli(["validate", "valid-manifest.json"], validateOk.io)).toBe(0);
    expect(validateOk.stdoutLines.join("\n")).toContain("Manifest is valid.");
    expect(validateOk.stdoutLines.join("\n")).toContain("asset-transfers");

    // validate: invalid -> 1
    const validateBad = createIoRecorder(tmpRoot);
    expect(await runCli(["validate", "invalid-manifest.json"], validateBad.io)).toBe(1);
    expect(validateBad.stderrLines.join("\n")).toContain("version");

    // validate: missing file -> 1
    const validateMissing = createIoRecorder(tmpRoot);
    expect(await runCli(["validate", "missing.json"], validateMissing.io)).toBe(1);
    expect(validateMissing.stderrLines.join("\n")).toContain("Failed to read");

    // scaffold: valid -> 0
    const outDir = path.join(tmpRoot, "out-module");
    const scaffoldOk = createIoRecorder(tmpRoot);
    expect(
      await runCli(
        [
          "scaffold",
          "field-inspections",
          "--name",
          "Field Inspections",
          "--entity",
          "FieldInspection",
          "--out",
          outDir,
        ],
        scaffoldOk.io,
      ),
    ).toBe(0);
    expect(scaffoldOk.stdoutLines.join("\n")).toContain("field-inspections");
    expect(
      (await stat(path.join(outDir, "src", "field-inspections.invariants.test.ts"))).isFile(),
    ).toBe(true);

    // scaffold: invalid id -> 1
    const scaffoldBad = createIoRecorder(tmpRoot);
    expect(
      await runCli(
        ["scaffold", "BadId", "--name", "Bad", "--entity", "BadEntity", "--out", outDir],
        scaffoldBad.io,
      ),
    ).toBe(1);
    expect(scaffoldBad.stderrLines.join("\n")).toContain("Scaffold failed");

    // scaffold: missing required flags -> 1
    const scaffoldMissing = createIoRecorder(tmpRoot);
    expect(await runCli(["scaffold", "only-id"], scaffoldMissing.io)).toBe(1);
    expect(scaffoldMissing.stderrLines.join("\n")).toContain("Usage:");

    // fuzz: valid -> 0
    const fuzzOk = createIoRecorder(tmpRoot);
    expect(
      await runCli(["fuzz", validJsonPath, "--runs", "6", "--seed", "20261218"], fuzzOk.io),
    ).toBe(0);
    expect(fuzzOk.stdoutLines.join("\n")).toContain("Fuzz verification PASSED");
    expect(fuzzOk.stdoutLines.join("\n")).toContain("runs=6");

    // fuzz: invalid manifest -> 1
    const fuzzBadManifest = createIoRecorder(tmpRoot);
    expect(await runCli(["fuzz", invalidJsonPath, "--runs", "4"], fuzzBadManifest.io)).toBe(1);
    expect(fuzzBadManifest.stderrLines.join("\n")).toContain("Cannot fuzz invalid manifest");

    // fuzz: invalid --runs -> 1
    const fuzzBadRuns = createIoRecorder(tmpRoot);
    expect(await runCli(["fuzz", validJsonPath, "--runs", "0"], fuzzBadRuns.io)).toBe(1);
    expect(fuzzBadRuns.stderrLines.join("\n")).toContain("--runs");
  });
});
