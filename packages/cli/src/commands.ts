import { readFile } from "node:fs/promises";
import path from "node:path";
import { type ModuleManifest, ModuleManifestSchema } from "@tenon/manifest-sdk";
import { type FuzzSummary, runModuleFuzzSuite } from "@tenon/sim-harness";
import {
  buildConsolidatedChartOfAccounts,
  findChartOfAccountsConflicts,
  formatChartOfAccountsConflicts,
  formatChartOfAccountsTable,
} from "./chart-of-accounts.js";
import { scaffoldModuleSlice } from "./scaffold.js";

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidateManifestResult =
  | { ok: true; manifest: ModuleManifest }
  | { ok: false; errors: ValidationIssue[] };

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  cwd?: string;
}

const DEFAULT_FUZZ_RUNS = 20;
const DEFAULT_FUZZ_SEED = 20261218;

const USAGE_TEXT = [
  "tenon - Tenon ERP manifest factory & verification CLI",
  "",
  "Usage:",
  "  tenon help",
  "  tenon validate <path-to-json>",
  '  tenon scaffold <module-id> --name "<Name>" --entity "<Entity>" [--out <dir>] [--description "<Desc>"]',
  "  tenon fuzz <path-to-json> [--runs 20] [--seed 20261218]",
  "  tenon coa [<path-to-json>...] [--json]",
  "",
  "Commands:",
  "  coa   Consolidate the shared chart of accounts across modules (built-in modules",
  "        by default, or the given manifest JSON files) and fail on conflicting",
  "        name/type/normal-balance declarations or code-range violations",
  "        (1xxx asset, 2xxx liability, 3xxx equity, 4xxx revenue, 5xxx-9xxx expense).",
].join("\n");

export function validateManifestJson(rawJson: string): ValidateManifestResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errors: [{ path: "$", message: `Invalid JSON: ${message}` }],
    };
  }

  const result = ModuleManifestSchema.safeParse(parsed);
  if (result.success) {
    return { ok: true, manifest: result.data };
  }

  return {
    ok: false,
    errors: result.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join(".") : "$",
      message: issue.message,
    })),
  };
}

export function formatModuleSummary(manifests: readonly ModuleManifest[]): string {
  if (manifests.length === 0) {
    return "No modules provided.";
  }

  const lines: string[] = [];
  for (const manifest of manifests) {
    const ledgerHookCount = manifest.transitions.reduce(
      (total, transition) => total + transition.ledgerHooks.length,
      0,
    );
    const surfaceNames = ["web"];
    if (manifest.surfaces.desktop !== undefined) {
      surfaceNames.push("desktop");
    }
    if (manifest.surfaces.mobile !== undefined) {
      surfaceNames.push("mobile");
    }

    lines.push(
      `${manifest.id} (${manifest.name} v${manifest.version}) [${manifest.entityName}]`,
      `  table=${manifest.tableName} fields=${manifest.fields.length} relations=${manifest.relations.length} states=${manifest.states.length} transitions=${manifest.transitions.length} roles=${manifest.roles.length} accounts=${manifest.chartOfAccounts.length} ledgerHooks=${ledgerHookCount} surfaces=${surfaceNames.join(",")}`,
    );
  }
  return lines.join("\n");
}

function formatFuzzSummary(manifest: ModuleManifest, summary: FuzzSummary, seed: number): string {
  return [
    `Fuzz verification PASSED for ${manifest.id} (seed=${seed})`,
    `  runs=${summary.runsExecuted} commands=${summary.totalCommandsExecuted} transitionsSucceeded=${summary.transitionsSucceeded}`,
    `  rbacDenials=${summary.rbacDenialsVerified} invalidTransitionsBlocked=${summary.invalidTransitionsBlocked} guardViolationsBlocked=${summary.guardViolationsBlocked} periodLocksEnforced=${summary.periodLocksEnforced}`,
  ].join("\n");
}

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string>;
}

function parseFlags(
  args: readonly string[],
  allowedFlags: ReadonlySet<string>,
): { ok: true; parsed: ParsedArgs } | { ok: false; error: string } {
  const positionals: string[] = [];
  const flags = new Map<string, string>();

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;

    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const value = token.slice(eqIdx + 1);
        if (!allowedFlags.has(key)) {
          return { ok: false, error: `Unknown option "--${key}"` };
        }
        flags.set(key, value);
      } else {
        const key = token.slice(2);
        if (!allowedFlags.has(key)) {
          return { ok: false, error: `Unknown option "--${key}"` };
        }
        const next = args[i + 1];
        if (next === undefined || next.startsWith("--")) {
          return { ok: false, error: `Missing value for option "--${key}"` };
        }
        flags.set(key, next);
        i += 1;
      }
    } else {
      positionals.push(token);
    }
  }

  return { ok: true, parsed: { positionals, flags } };
}

function parseIntegerFlag(
  raw: string | undefined,
  flagName: string,
  defaultValue: number,
  minValue?: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: defaultValue };
  }
  if (!/^-?\d+$/.test(raw.trim())) {
    return { ok: false, error: `Invalid integer for --${flagName}: "${raw}"` };
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value)) {
    return { ok: false, error: `Out-of-range integer for --${flagName}: "${raw}"` };
  }
  if (minValue !== undefined && value < minValue) {
    return { ok: false, error: `Option --${flagName} must be >= ${minValue} (got ${value})` };
  }
  return { ok: true, value };
}

async function readManifestFile(
  filePath: string,
  cwd: string,
): Promise<{ ok: true; manifest: ModuleManifest } | { ok: false; errors: string[] }> {
  const resolved = path.resolve(cwd, filePath);
  let rawJson: string;
  try {
    rawJson = await readFile(resolved, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [`Failed to read "${resolved}": ${message}`] };
  }

  const validated = validateManifestJson(rawJson);
  if (!validated.ok) {
    return {
      ok: false,
      errors: validated.errors.map((issue) => `${issue.path}: ${issue.message}`),
    };
  }
  return { ok: true, manifest: validated.manifest };
}

export async function runCli(argv: readonly string[], io?: CliIo): Promise<number> {
  const stdout =
    io?.stdout ??
    ((s: string) => {
      process.stdout.write(`${s}\n`);
    });
  const stderr =
    io?.stderr ??
    ((s: string) => {
      process.stderr.write(`${s}\n`);
    });
  const cwd = io?.cwd ?? process.cwd();

  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    stdout(USAGE_TEXT);
    return 0;
  }

  if (command === "validate") {
    const parsed = parseFlags(rest, new Set());
    if (!parsed.ok) {
      stderr(parsed.error);
      return 1;
    }
    const targetPath = parsed.parsed.positionals[0];
    if (!targetPath || parsed.parsed.positionals.length !== 1) {
      stderr("Usage: tenon validate <path-to-json>");
      return 1;
    }

    const loaded = await readManifestFile(targetPath, cwd);
    if (!loaded.ok) {
      stderr(`Manifest validation failed (${loaded.errors.length} error(s)):`);
      for (const errLine of loaded.errors) {
        stderr(`  - ${errLine}`);
      }
      return 1;
    }

    stdout("Manifest is valid.");
    stdout(formatModuleSummary([loaded.manifest]));
    return 0;
  }

  if (command === "scaffold") {
    const parsed = parseFlags(rest, new Set(["name", "entity", "out", "description"]));
    if (!parsed.ok) {
      stderr(parsed.error);
      return 1;
    }

    const moduleId = parsed.parsed.positionals[0];
    const name = parsed.parsed.flags.get("name");
    const entityName = parsed.parsed.flags.get("entity");
    const outFlag = parsed.parsed.flags.get("out");
    const description = parsed.parsed.flags.get("description");

    if (!moduleId || !name || !entityName) {
      stderr(
        'Usage: tenon scaffold <module-id> --name "<Name>" --entity "<Entity>" [--out <dir>] [--description "<Desc>"]',
      );
      return 1;
    }

    const targetDir = outFlag
      ? path.resolve(cwd, outFlag)
      : path.resolve(cwd, "packages", "modules", moduleId);

    try {
      const result = await scaffoldModuleSlice({
        targetDir,
        id: moduleId,
        name,
        entityName,
        description,
      });
      stdout(`Scaffolded module "${result.manifest.id}" into ${targetDir}:`);
      for (const file of result.files) {
        stdout(`  - ${file}`);
      }
      stdout(formatModuleSummary([result.manifest]));
      return 0;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      stderr(`Scaffold failed: ${message}`);
      return 1;
    }
  }

  if (command === "fuzz") {
    const parsed = parseFlags(rest, new Set(["runs", "seed", "max-commands"]));
    if (!parsed.ok) {
      stderr(parsed.error);
      return 1;
    }

    const targetPath = parsed.parsed.positionals[0];
    if (!targetPath || parsed.parsed.positionals.length !== 1) {
      stderr("Usage: tenon fuzz <path-to-json> [--runs 20] [--seed 20261218]");
      return 1;
    }

    const runsParsed = parseIntegerFlag(
      parsed.parsed.flags.get("runs"),
      "runs",
      DEFAULT_FUZZ_RUNS,
      1,
    );
    if (!runsParsed.ok) {
      stderr(runsParsed.error);
      return 1;
    }

    const seedParsed = parseIntegerFlag(parsed.parsed.flags.get("seed"), "seed", DEFAULT_FUZZ_SEED);
    if (!seedParsed.ok) {
      stderr(seedParsed.error);
      return 1;
    }

    const maxCommandsRaw = parsed.parsed.flags.get("max-commands");
    let maxCommandsPerRun: number | undefined;
    if (maxCommandsRaw !== undefined) {
      const maxParsed = parseIntegerFlag(maxCommandsRaw, "max-commands", 16, 4);
      if (!maxParsed.ok) {
        stderr(maxParsed.error);
        return 1;
      }
      maxCommandsPerRun = maxParsed.value;
    }

    const loaded = await readManifestFile(targetPath, cwd);
    if (!loaded.ok) {
      stderr(`Cannot fuzz invalid manifest (${loaded.errors.length} error(s)):`);
      for (const errLine of loaded.errors) {
        stderr(`  - ${errLine}`);
      }
      return 1;
    }

    try {
      const summary = await runModuleFuzzSuite(loaded.manifest, {
        numRuns: runsParsed.value,
        seed: seedParsed.value,
        ...(maxCommandsPerRun !== undefined ? { maxCommandsPerRun } : {}),
      });
      stdout(formatFuzzSummary(loaded.manifest, summary, seedParsed.value));
      return 0;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      stderr(`Fuzz suite failed for "${loaded.manifest.id}": ${message}`);
      return 1;
    }
  }

  if (command === "coa") {
    const json = rest.includes("--json");
    const parsed = parseFlags(
      rest.filter((token) => token !== "--json"),
      new Set(),
    );
    if (!parsed.ok) {
      stderr(parsed.error);
      stderr("Usage: tenon coa [<path-to-json>...] [--json]");
      return 1;
    }

    let manifests: readonly ModuleManifest[];
    let source: string;
    if (parsed.parsed.positionals.length === 0) {
      const { DEFAULT_MODULE_MANIFESTS } = await import("./default-manifests.js");
      manifests = DEFAULT_MODULE_MANIFESTS;
      source = "built-in modules";
    } else {
      const loadedManifests: ModuleManifest[] = [];
      let failed = false;
      for (const filePath of parsed.parsed.positionals) {
        const loaded = await readManifestFile(filePath, cwd);
        if (!loaded.ok) {
          failed = true;
          stderr(`Invalid manifest "${filePath}" (${loaded.errors.length} error(s)):`);
          for (const errLine of loaded.errors) {
            stderr(`  - ${errLine}`);
          }
        } else {
          loadedManifests.push(loaded.manifest);
        }
      }
      if (failed) {
        return 1;
      }
      manifests = loadedManifests;
      source = `${loadedManifests.length} manifest file(s)`;
    }

    const accounts = buildConsolidatedChartOfAccounts(manifests);
    const conflicts = findChartOfAccountsConflicts(manifests);
    const ok = conflicts.length === 0;

    if (json) {
      stdout(
        JSON.stringify(
          {
            ok,
            moduleCount: manifests.length,
            modules: manifests.map((m) => m.id),
            accountCount: accounts.length,
            accounts,
            conflicts,
          },
          null,
          2,
        ),
      );
    } else {
      stdout(
        `Consolidated chart of accounts: ${accounts.length} account(s) across ${manifests.length} module(s) (${source})`,
      );
      stdout(formatChartOfAccountsTable(accounts));
      if (ok) {
        stdout("No chart-of-accounts conflicts.");
      }
    }

    if (!ok) {
      stderr(`Chart-of-accounts governance FAILED: ${conflicts.length} conflict(s):`);
      stderr(formatChartOfAccountsConflicts(conflicts));
      return 1;
    }
    return 0;
  }

  stderr(`Unknown command "${command}". Run "tenon --help" for usage.`);
  return 1;
}
