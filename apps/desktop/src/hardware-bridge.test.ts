import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  HardwareCapabilityError,
  MockHardwareBridge,
  createManifestHardwareBridge,
  createTauriHardwareAdapter,
  formatReceiptPayload,
} from "./index.js";

function createTestManifest(
  desktopSurface?: ModuleManifest["surfaces"]["desktop"],
): ModuleManifest {
  return defineModule({
    id: "dock-receipts",
    name: "Dock Receipts",
    version: "1.0.0",
    description: "Generic fixture manifest for verifying desktop shell capability gating",
    entityName: "DockReceipt",
    tableName: "dock_receipts",
    fields: [
      {
        name: "documentNumber",
        label: "Document #",
        type: "string",
        required: true,
        surfaceHint: "monospace",
      },
      {
        name: "partnerName",
        label: "Partner",
        type: "string",
        required: true,
      },
      {
        name: "receivedDate",
        label: "Received Date",
        type: "date",
        required: true,
      },
      {
        name: "inspected",
        label: "QC Passed",
        type: "boolean",
        required: false,
        defaultValue: false,
      },
      {
        name: "totalAmountCents",
        label: "Total Amount",
        type: "money",
        required: true,
        readOnly: true,
        computed: {
          kind: "line_sum",
          relation: "items",
          field: "lineTotalCents",
        },
      },
      {
        name: "notes",
        label: "Notes",
        type: "text",
        required: false,
      },
    ],
    relations: [
      {
        name: "items",
        label: "Receipt Lines",
        kind: "line_items",
        lineFields: [
          { name: "sku", label: "SKU", type: "string", required: true },
          { name: "quantity", label: "Qty", type: "integer", required: true, min: 1 },
          { name: "unitPriceCents", label: "Unit", type: "money", required: true, min: 1 },
          {
            name: "lineTotalCents",
            label: "Line Total",
            type: "money",
            required: true,
            readOnly: true,
            computed: { kind: "multiply", leftField: "quantity", rightField: "unitPriceCents" },
          },
        ],
      },
    ],
    roles: [
      {
        id: "receiver",
        label: "Receiver",
        permissions: ["read", "create", "update", "transition"],
      },
    ],
    chartOfAccounts: [
      { code: "1300", name: "Inventory", type: "asset", normalBalance: "debit" },
      { code: "2110", name: "GRNI", type: "liability", normalBalance: "credit" },
    ],
    states: [
      {
        id: "draft",
        label: "Draft",
        initial: true,
        editableFields: ["partnerName", "receivedDate", "inspected", "notes"],
        editableRelations: ["items"],
      },
      { id: "confirmed", label: "Confirmed", terminal: true },
    ],
    transitions: [
      {
        id: "confirm",
        label: "Confirm",
        from: ["draft"],
        to: "confirmed",
        allowedRoles: ["receiver"],
        guards: [{ type: "field_positive", field: "totalAmountCents" }],
        ledgerHooks: [
          {
            id: "book_receipt",
            descriptionTemplate: "Receipt {{documentNumber}}",
            entries: [
              {
                accountCode: "1300",
                side: "debit",
                amount: { kind: "field", field: "totalAmountCents" },
              },
              {
                accountCode: "2110",
                side: "credit",
                amount: { kind: "field", field: "totalAmountCents" },
              },
            ],
          },
        ],
      },
    ],
    surfaces: {
      web: {
        primitives: ["CollectionView", "RecordDetail", "StateActionBar"],
        collection: {
          title: "Dock Receipts",
          columns: ["documentNumber", "partnerName", "totalAmountCents", "state"],
        },
        detail: {
          titleField: "documentNumber",
          subtitleField: "partnerName",
          sections: [
            {
              id: "header",
              title: "Header",
              fields: ["documentNumber", "partnerName", "receivedDate", "inspected"],
            },
            {
              id: "totals",
              title: "Totals & Notes",
              fields: ["totalAmountCents", "notes"],
            },
          ],
          lineItemRelation: "items",
        },
      },
      desktop: desktopSurface,
    },
  });
}

describe("@tenon/desktop hardware bridge", () => {
  it("allows declared barcode and receipt_printer bridges while blocking undeclared scale", async () => {
    const manifest = createTestManifest({
      shortcuts: {
        "mod+n": "create_record",
        "mod+enter": "primary_transition",
      },
      hardwareBridges: ["barcode", "receipt_printer"],
      printable: true,
    });
    const mockAdapter = new MockHardwareBridge({
      barcodeQueue: ["SKU-9042-A"],
      scaleReadingsGrams: [4250],
    });
    const bridge = createManifestHardwareBridge(manifest, mockAdapter);

    expect(bridge.moduleId).toBe("dock-receipts");
    expect(bridge.printable).toBe(true);
    expect(bridge.hasCapability("barcode")).toBe(true);
    expect(bridge.hasCapability("receipt_printer")).toBe(true);
    expect(bridge.hasCapability("scale")).toBe(false);

    const scan = await bridge.scanBarcode();
    expect(scan).toEqual({
      code: "SKU-9042-A",
      symbology: "CODE128",
      simulated: true,
    });

    const printResult = await bridge.printReceipt("TEST RECEIPT");
    expect(printResult.jobId).toBe("mock-print-1");
    expect(printResult.bytesWritten).toBe(12);
    expect(mockAdapter.getLastPrintedReceipt()).toBe("TEST RECEIPT");

    await expect(bridge.readScaleGrams()).rejects.toThrow(HardwareCapabilityError);
    try {
      await bridge.readScaleGrams();
    } catch (err) {
      expect(err).toBeInstanceOf(HardwareCapabilityError);
      if (err instanceof HardwareCapabilityError) {
        expect(err.code).toBe("HARDWARE_CAPABILITY_DENIED");
        expect(err.moduleId).toBe("dock-receipts");
        expect(err.capability).toBe("scale");
        expect(err.declaredCapabilities).toEqual(["barcode", "receipt_printer"]);
      }
    }

    // Adapter must never be invoked for an unauthorized capability
    expect(mockAdapter.callCounts).toEqual({
      scanBarcode: 1,
      readScaleGrams: 0,
      printReceipt: 1,
    });
  });

  it("allows scale when declared and blocks undeclared barcode and receipt_printer", async () => {
    const manifest = createTestManifest({
      hardwareBridges: ["scale"],
      printable: false,
    });
    const mockAdapter = new MockHardwareBridge({
      scaleReadingsGrams: [1875],
    });
    const bridge = createManifestHardwareBridge(manifest, mockAdapter);

    const reading = await bridge.readScaleGrams();
    expect(reading).toEqual({
      grams: 1875,
      stable: true,
      unit: "g",
      simulated: true,
    });

    await expect(bridge.scanBarcode()).rejects.toThrow(HardwareCapabilityError);
    await expect(bridge.printReceipt("BLOCKED")).rejects.toThrow(HardwareCapabilityError);
    await expect(
      bridge.printRecordReceipt({ documentNumber: "DR-100", partnerName: "Acme" }),
    ).rejects.toThrow(HardwareCapabilityError);
  });

  it("blocks all hardware capabilities when manifest omits surfaces.desktop", async () => {
    const manifest = createTestManifest(undefined);
    const mockAdapter = new MockHardwareBridge();
    const bridge = createManifestHardwareBridge(manifest, mockAdapter);

    expect(bridge.capabilities).toEqual([]);
    expect(bridge.printable).toBe(false);
    expect(bridge.listShortcuts()).toEqual([]);
    expect(bridge.getShortcutAction("mod+n")).toBeUndefined();

    await expect(bridge.scanBarcode()).rejects.toThrow(HardwareCapabilityError);
    await expect(bridge.readScaleGrams()).rejects.toThrow(HardwareCapabilityError);
    await expect(bridge.printReceipt("BLOCKED")).rejects.toThrow(HardwareCapabilityError);
  });

  it("looks up declared desktop shortcuts case-insensitively", () => {
    const manifest = createTestManifest({
      shortcuts: {
        "mod+n": "create_record",
        "mod+enter": "primary_transition",
      },
      hardwareBridges: ["barcode"],
      printable: false,
    });
    const bridge = createManifestHardwareBridge(manifest, new MockHardwareBridge());

    expect(bridge.getShortcutAction("mod+n")).toBe("create_record");
    expect(bridge.getShortcutAction(" MOD + ENTER ")).toBe("primary_transition");
    expect(bridge.getShortcutAction("mod+k")).toBeUndefined();
    expect(bridge.listShortcuts()).toEqual([
      { shortcut: "mod+n", action: "create_record" },
      { shortcut: "mod+enter", action: "primary_transition" },
    ]);
  });

  it("formats deterministic receipts purely from manifest detail sections and fields", async () => {
    const manifest = createTestManifest({
      hardwareBridges: ["receipt_printer"],
      printable: true,
    });
    const recordData = {
      documentNumber: "DR-2026-0042",
      partnerName: "Pacific Logistics",
      receivedDate: "2026-12-17",
      inspected: true,
      totalAmountCents: 125_050,
      notes: "",
    };

    const receiptA = formatReceiptPayload(manifest, recordData);
    const receiptB = formatReceiptPayload(manifest, recordData);

    expect(receiptA).toBe(receiptB);
    expect(receiptA).toContain("DOCK RECEIPTS (v1.0.0)");
    expect(receiptA).toContain("Document #:");
    expect(receiptA).toContain("DR-2026-0042");
    expect(receiptA).toContain("Partner:");
    expect(receiptA).toContain("Pacific Logistics");
    expect(receiptA).toContain("[HEADER]");
    expect(receiptA).toContain("QC Passed:");
    expect(receiptA).toContain("Yes");
    expect(receiptA).toContain("[TOTALS & NOTES]");
    expect(receiptA).toContain("Total Amount:");
    expect(receiptA).toContain("$1,250.50");
    expect(receiptA).toContain("Notes:");

    const withLines = formatReceiptPayload(manifest, recordData, {
      recordId: "rec_01",
      stateLabel: "Confirmed",
      lines: {
        items: [{ sku: "BOLT-M8", quantity: 10, unitPriceCents: 12_505, lineTotalCents: 125_050 }],
      },
    });
    expect(withLines).toContain("Record ID:");
    expect(withLines).toContain("rec_01");
    expect(withLines).toContain("Status:");
    expect(withLines).toContain("Confirmed");
    expect(withLines).toContain("[RECEIPT LINES] (1)");
    expect(withLines).toContain(
      "1. SKU: BOLT-M8 | Qty: 10 | Unit: $125.05 | Line Total: $1,250.50",
    );

    const mockAdapter = new MockHardwareBridge();
    const bridge = createManifestHardwareBridge(manifest, mockAdapter);
    const printJob = await bridge.printRecordReceipt(recordData);
    expect(printJob.jobId).toBe("mock-print-1");
    expect(mockAdapter.getLastPrintedReceipt()).toBe(receiptA);
  });

  it("delegates to Tauri v2 invoke commands via createTauriHardwareAdapter", async () => {
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "scan_barcode") {
        return { code: "EAN-555", symbology: "EAN13", simulated: false };
      }
      if (cmd === "read_scale_grams") {
        return { grams: 500, stable: true, unit: "g", simulated: false };
      }
      if (cmd === "print_receipt") {
        const payload = String(args?.payload ?? "");
        return { jobId: "tauri-1", bytesWritten: payload.length, simulated: false };
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });

    const adapter = createTauriHardwareAdapter(
      invoke as <T>(c: string, a?: Record<string, unknown>) => Promise<T>,
    );
    const manifest = createTestManifest({
      hardwareBridges: ["barcode", "scale", "receipt_printer"],
      printable: true,
    });
    const bridge = createManifestHardwareBridge(manifest, adapter);

    expect(await bridge.scanBarcode()).toEqual({
      code: "EAN-555",
      symbology: "EAN13",
      simulated: false,
    });
    expect(await bridge.readScaleGrams()).toEqual({
      grams: 500,
      stable: true,
      unit: "g",
      simulated: false,
    });
    expect(await bridge.printReceipt("HELLO")).toEqual({
      jobId: "tauri-1",
      bytesWritten: 5,
      simulated: false,
    });

    expect(invoke).toHaveBeenNthCalledWith(1, "scan_barcode");
    expect(invoke).toHaveBeenNthCalledWith(2, "read_scale_grams");
    expect(invoke).toHaveBeenNthCalledWith(3, "print_receipt", { payload: "HELLO" });
  });
});
