import {
  type FieldDefinition,
  type LineFieldDefinition,
  type ModuleManifest,
  type RecordData,
  type RecordLines,
  formatMoneyCents,
} from "@tenon/manifest-sdk";

export type HardwareBridgeCapability = "barcode" | "scale" | "receipt_printer";

export interface BarcodeScanResult {
  readonly code: string;
  readonly symbology: string;
  readonly simulated: boolean;
}

export interface ScaleReading {
  readonly grams: number;
  readonly stable: boolean;
  readonly unit: "g";
  readonly simulated: boolean;
}

export interface ReceiptPrintResult {
  readonly jobId: string;
  readonly bytesWritten: number;
  readonly simulated: boolean;
}

export interface HardwareBridgeAdapter {
  scanBarcode(): Promise<BarcodeScanResult>;
  readScaleGrams(): Promise<ScaleReading>;
  printReceipt(payload: string): Promise<ReceiptPrintResult>;
}

export type TauriInvokeFn = <TResult>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<TResult>;

export class HardwareCapabilityError extends Error {
  readonly code = "HARDWARE_CAPABILITY_DENIED" as const;
  readonly moduleId: string;
  readonly capability: HardwareBridgeCapability;
  readonly declaredCapabilities: readonly HardwareBridgeCapability[];

  constructor(
    moduleId: string,
    capability: HardwareBridgeCapability,
    declaredCapabilities: readonly HardwareBridgeCapability[],
  ) {
    const declaredText = declaredCapabilities.length > 0 ? declaredCapabilities.join(", ") : "none";
    super(
      `Module "${moduleId}" is not authorized to use hardware bridge "${capability}" (declared: ${declaredText}).`,
    );
    this.name = "HardwareCapabilityError";
    this.moduleId = moduleId;
    this.capability = capability;
    this.declaredCapabilities = [...declaredCapabilities];
  }
}

export interface MockHardwareBridgeOptions {
  readonly barcodeQueue?: ReadonlyArray<string | BarcodeScanResult>;
  readonly defaultBarcode?: string;
  readonly defaultSymbology?: string;
  readonly scaleReadingsGrams?: readonly number[];
  readonly defaultScaleGrams?: number;
}

export interface MockPrintJob {
  readonly jobId: string;
  readonly payload: string;
  readonly bytesWritten: number;
}

/**
 * Deterministic in-memory HardwareBridgeAdapter for automated tests and
 * local development without attached physical USB/serial peripherals.
 */
export class MockHardwareBridge implements HardwareBridgeAdapter {
  private readonly barcodeQueue: Array<string | BarcodeScanResult>;
  private readonly defaultBarcode: string;
  private readonly defaultSymbology: string;
  private readonly scaleQueue: number[];
  private readonly defaultScaleGrams: number;
  private readonly printJobs: MockPrintJob[] = [];
  private scanCallCount = 0;
  private scaleCallCount = 0;
  private printCallCount = 0;

  constructor(options: MockHardwareBridgeOptions = {}) {
    this.barcodeQueue = [...(options.barcodeQueue ?? [])];
    this.defaultBarcode = options.defaultBarcode ?? "SKU-0001";
    this.defaultSymbology = options.defaultSymbology ?? "CODE128";
    this.scaleQueue = [...(options.scaleReadingsGrams ?? [])];
    this.defaultScaleGrams = options.defaultScaleGrams ?? 1000;
  }

  get printedJobs(): readonly MockPrintJob[] {
    return this.printJobs;
  }

  get callCounts(): Readonly<{
    scanBarcode: number;
    readScaleGrams: number;
    printReceipt: number;
  }> {
    return {
      scanBarcode: this.scanCallCount,
      readScaleGrams: this.scaleCallCount,
      printReceipt: this.printCallCount,
    };
  }

  getLastPrintedReceipt(): string | undefined {
    const last = this.printJobs[this.printJobs.length - 1];
    return last?.payload;
  }

  async scanBarcode(): Promise<BarcodeScanResult> {
    this.scanCallCount += 1;
    const next = this.barcodeQueue.shift();
    if (next === undefined) {
      return {
        code: this.defaultBarcode,
        symbology: this.defaultSymbology,
        simulated: true,
      };
    }
    if (typeof next === "string") {
      return {
        code: next,
        symbology: this.defaultSymbology,
        simulated: true,
      };
    }
    return next;
  }

  async readScaleGrams(): Promise<ScaleReading> {
    this.scaleCallCount += 1;
    const next = this.scaleQueue.shift();
    return {
      grams: next ?? this.defaultScaleGrams,
      stable: true,
      unit: "g",
      simulated: true,
    };
  }

  async printReceipt(payload: string): Promise<ReceiptPrintResult> {
    if (payload.trim().length === 0) {
      throw new Error("Receipt payload cannot be empty");
    }
    this.printCallCount += 1;
    const bytesWritten = new TextEncoder().encode(payload).byteLength;
    const jobId = `mock-print-${this.printCallCount}`;
    this.printJobs.push({ jobId, payload, bytesWritten });
    return {
      jobId,
      bytesWritten,
      simulated: true,
    };
  }
}

/**
 * Adapts a Tauri v2 `invoke` function onto the HardwareBridgeAdapter contract
 * without coupling this module to browser/webview globals at import time.
 */
export function createTauriHardwareAdapter(invoke: TauriInvokeFn): HardwareBridgeAdapter {
  return {
    scanBarcode: () => invoke<BarcodeScanResult>("scan_barcode"),
    readScaleGrams: () => invoke<ScaleReading>("read_scale_grams"),
    printReceipt: (payload: string) => invoke<ReceiptPrintResult>("print_receipt", { payload }),
  };
}

export interface ShortcutBinding {
  readonly shortcut: string;
  readonly action: string;
}

export interface FormatReceiptOptions {
  readonly width?: number;
  readonly currency?: string;
  readonly stateLabel?: string;
  readonly recordId?: string;
  readonly lines?: RecordLines;
}

function normalizeShortcutKey(keyCombo: string): string {
  return keyCombo.trim().toLowerCase().replace(/\s+/g, "");
}

function formatFieldValue(
  field: Pick<FieldDefinition | LineFieldDefinition, "type">,
  value: unknown,
  currency: string,
): string {
  if (value === undefined || value === null || value === "") {
    return "-";
  }
  switch (field.type) {
    case "money":
      return typeof value === "number" && Number.isFinite(value)
        ? formatMoneyCents(Math.trunc(value), currency)
        : String(value);
    case "boolean":
      return value === true ? "Yes" : "No";
    case "integer":
      return typeof value === "number" && Number.isFinite(value)
        ? String(Math.trunc(value))
        : String(value);
    case "string":
    case "text":
    case "date":
    case "datetime":
    case "enum":
    case "reference":
      return String(value);
  }
}

function formatKeyValueLine(label: string, value: string, width: number): string {
  const cleanLabel = `${label}:`;
  const gap = width - cleanLabel.length - value.length;
  if (gap >= 1) {
    return `${cleanLabel}${" ".repeat(gap)}${value}`;
  }
  return `${cleanLabel} ${value}`;
}

/**
 * Generates a deterministic plain-text receipt purely from the module manifest's
 * detail sections, field definitions, and optional line-item relation metadata.
 * Contains zero module-specific field names or business logic.
 */
export function formatReceiptPayload(
  manifest: ModuleManifest,
  recordData: RecordData,
  options: FormatReceiptOptions = {},
): string {
  const width = Math.max(24, Math.trunc(options.width ?? 42));
  const currency = options.currency ?? "USD";
  const divider = "=".repeat(width);
  const subDivider = "-".repeat(width);

  const fieldByName = new Map<string, FieldDefinition>();
  for (const field of manifest.fields) {
    fieldByName.set(field.name, field);
  }

  const { detail } = manifest.surfaces.web;
  const titleField = fieldByName.get(detail.titleField);
  const titleValue = titleField
    ? formatFieldValue(titleField, recordData[detail.titleField], currency)
    : String(recordData[detail.titleField] ?? "-");

  const output: string[] = [divider, `${manifest.name.toUpperCase()} (v${manifest.version})`];

  output.push(formatKeyValueLine(titleField?.label ?? detail.titleField, titleValue, width));

  if (detail.subtitleField !== undefined) {
    const subtitleField = fieldByName.get(detail.subtitleField);
    const subtitleValue = subtitleField
      ? formatFieldValue(subtitleField, recordData[detail.subtitleField], currency)
      : String(recordData[detail.subtitleField] ?? "-");
    output.push(
      formatKeyValueLine(subtitleField?.label ?? detail.subtitleField, subtitleValue, width),
    );
  }

  if (options.recordId !== undefined) {
    output.push(formatKeyValueLine("Record ID", options.recordId, width));
  }

  if (options.stateLabel !== undefined) {
    output.push(formatKeyValueLine("Status", options.stateLabel, width));
  }

  for (const section of detail.sections) {
    output.push(subDivider);
    output.push(`[${section.title.toUpperCase()}]`);
    for (const fieldName of section.fields) {
      const fieldDef = fieldByName.get(fieldName);
      if (!fieldDef) continue;
      const formatted = formatFieldValue(fieldDef, recordData[fieldName], currency);
      output.push(formatKeyValueLine(fieldDef.label, formatted, width));
    }
  }

  if (detail.lineItemRelation !== undefined && options.lines !== undefined) {
    const relation = manifest.relations.find((rel) => rel.name === detail.lineItemRelation);
    const rows = options.lines[detail.lineItemRelation];
    if (relation && relation.kind === "line_items" && relation.lineFields && rows) {
      output.push(subDivider);
      output.push(`[${relation.label.toUpperCase()}] (${rows.length})`);
      for (const [index, row] of rows.entries()) {
        const parts: string[] = [];
        for (const lf of relation.lineFields) {
          parts.push(`${lf.label}: ${formatFieldValue(lf, row[lf.name], currency)}`);
        }
        output.push(`${index + 1}. ${parts.join(" | ")}`);
      }
    }
  }

  output.push(divider);
  return output.join("\n");
}

export interface ManifestHardwareBridge {
  readonly moduleId: string;
  readonly capabilities: readonly HardwareBridgeCapability[];
  readonly shortcuts: Readonly<Record<string, string>>;
  readonly printable: boolean;
  hasCapability(capability: HardwareBridgeCapability): boolean;
  assertCapability(capability: HardwareBridgeCapability): void;
  getShortcutAction(keyCombo: string): string | undefined;
  listShortcuts(): readonly ShortcutBinding[];
  scanBarcode(): Promise<BarcodeScanResult>;
  readScaleGrams(): Promise<ScaleReading>;
  printReceipt(payload: string): Promise<ReceiptPrintResult>;
  printRecordReceipt(
    recordData: RecordData,
    options?: FormatReceiptOptions,
  ): Promise<ReceiptPrintResult>;
}

/**
 * Creates a strictly capability-gated Hardware Bridge for a given ModuleManifest.
 * Every hardware invocation is verified against `manifest.surfaces.desktop?.hardwareBridges`
 * before delegating to the underlying physical or mock adapter.
 */
export function createManifestHardwareBridge(
  manifest: ModuleManifest,
  adapter: HardwareBridgeAdapter,
): ManifestHardwareBridge {
  const desktopSurface = manifest.surfaces.desktop;
  const declaredList: readonly HardwareBridgeCapability[] = Object.freeze([
    ...(desktopSurface?.hardwareBridges ?? []),
  ]);
  const capabilitySet = new Set<HardwareBridgeCapability>(declaredList);

  const rawShortcuts = desktopSurface?.shortcuts ?? {};
  const normalizedShortcuts = new Map<string, string>();
  const shortcutRecord: Record<string, string> = {};
  for (const [combo, action] of Object.entries(rawShortcuts)) {
    const normalized = normalizeShortcutKey(combo);
    normalizedShortcuts.set(normalized, action);
    shortcutRecord[combo] = action;
  }
  const frozenShortcuts: Readonly<Record<string, string>> = Object.freeze(shortcutRecord);

  const printable = desktopSurface?.printable ?? false;

  const hasCapability = (capability: HardwareBridgeCapability): boolean =>
    capabilitySet.has(capability);

  const assertCapability = (capability: HardwareBridgeCapability): void => {
    if (!capabilitySet.has(capability)) {
      throw new HardwareCapabilityError(manifest.id, capability, declaredList);
    }
  };

  return {
    moduleId: manifest.id,
    capabilities: declaredList,
    shortcuts: frozenShortcuts,
    printable,
    hasCapability,
    assertCapability,
    getShortcutAction(keyCombo: string): string | undefined {
      return normalizedShortcuts.get(normalizeShortcutKey(keyCombo));
    },
    listShortcuts(): readonly ShortcutBinding[] {
      return Object.entries(frozenShortcuts).map(([shortcut, action]) => ({
        shortcut,
        action,
      }));
    },
    async scanBarcode(): Promise<BarcodeScanResult> {
      assertCapability("barcode");
      return adapter.scanBarcode();
    },
    async readScaleGrams(): Promise<ScaleReading> {
      assertCapability("scale");
      return adapter.readScaleGrams();
    },
    async printReceipt(payload: string): Promise<ReceiptPrintResult> {
      assertCapability("receipt_printer");
      return adapter.printReceipt(payload);
    },
    async printRecordReceipt(
      recordData: RecordData,
      options?: FormatReceiptOptions,
    ): Promise<ReceiptPrintResult> {
      assertCapability("receipt_printer");
      const payload = formatReceiptPayload(manifest, recordData, options);
      return adapter.printReceipt(payload);
    },
  };
}
