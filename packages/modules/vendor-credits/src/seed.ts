import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface VendorCreditPersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const VENDOR_CREDIT_PERSONAS: VendorCreditPersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_ap_clerk",
    name: "Hannah Lin",
    title: "AP Clerk (Draft / Submit / Void)",
    roles: ["ap_clerk"],
  },
  {
    id: "actor_approver",
    name: "Marcus Chen",
    title: "Department Approver (Apply / Return to Draft)",
    roles: ["approver"],
  },
];

export interface VendorCreditSeedRecord {
  id: string;
  data: RecordData;
  lines: RecordLines;
  targetTransitions: Array<{
    transitionId: string;
    actorId: string;
    actorRoles: string[];
    reason?: string;
  }>;
}

export const VENDOR_CREDIT_SEEDS: VendorCreditSeedRecord[] = [
  {
    id: "vc_seed_001",
    data: {
      creditMemoRef: "VCM-2026-0101",
      vendorName: "Acme Industrial Supply",
      poReference: "PO-2026-0201",
      reason: "DEFECTIVE_RETURN",
      creditDate: "2026-12-12",
      currency: "USD",
      notes: "RMA-8842 issued for cracked aluminum housings received on Dock B.",
    },
    lines: {
      items: [
        {
          id: "vci_001_1",
          sku: "ALU-HSG-400",
          description: "CNC Machined 6061 Aluminum Housing (Defective Lot)",
          quantity: 4,
          unitCreditCents: 18500,
        },
        {
          id: "vci_001_2",
          sku: "GSK-SIL-012",
          description: "IP67 Silicone Perimeter Gasket (Damaged Seal)",
          quantity: 10,
          unitCreditCents: 1200,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "submit",
        actorId: "actor_ap_clerk",
        actorRoles: ["ap_clerk"],
      },
    ],
  },
  {
    id: "vc_seed_002",
    data: {
      creditMemoRef: "VCM-2026-0102",
      vendorName: "Pacific Precision Fasteners",
      poReference: "PO-2026-0214",
      reason: "SHORT_SHIPMENT",
      creditDate: "2026-12-17",
      currency: "USD",
      notes: "Draft credit memo awaiting packing slip reconciliation from warehouse.",
    },
    lines: {
      items: [
        {
          id: "vci_002_1",
          sku: "FST-SS-M8",
          description: "316 Stainless M8 Socket Head Cap Screw (Box of 500)",
          quantity: 3,
          unitCreditCents: 9500,
        },
      ],
    },
    targetTransitions: [],
  },
];
