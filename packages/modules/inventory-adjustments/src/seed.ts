import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface InventoryAdjustmentPersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const INVENTORY_ADJUSTMENT_PERSONAS: InventoryAdjustmentPersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_warehouse",
    name: "Devon Brooks",
    title: "Warehouse Specialist (Draft / Submit / Reject)",
    roles: ["warehouse"],
  },
  {
    id: "actor_inv_auditor",
    name: "Nadia Okafor",
    title: "Inventory Auditor (Review / Post Write-Off / Return)",
    roles: ["inventory_auditor"],
  },
];

export interface InventoryAdjustmentSeedRecord {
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

export const INVENTORY_ADJUSTMENT_SEEDS: InventoryAdjustmentSeedRecord[] = [
  {
    id: "adj_seed_001",
    data: {
      adjustmentNumber: "ADJ-2026-0401",
      warehouseCode: "WH_WEST",
      reasonCategory: "CYCLE_COUNT_SHRINKAGE",
      adjustmentDate: "2026-12-10",
      currency: "USD",
      notes: "Q4 Cycle Count Aisle B — verified recount variance signed off by audit lead.",
    },
    lines: {
      items: [
        {
          id: "adj_li_0401_1",
          sku: "ALU-HSG-400",
          description: "CNC Machined 6061 Aluminum Housing",
          quantityRemoved: 6,
          unitCostCents: 4250,
        },
        {
          id: "adj_li_0401_2",
          sku: "GSK-SIL-012",
          description: "IP67 Silicone Perimeter Gasket",
          quantityRemoved: 18,
          unitCostCents: 375,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "submit_review",
        actorId: "actor_warehouse",
        actorRoles: ["warehouse"],
      },
      {
        transitionId: "post_writeoff",
        actorId: "actor_inv_auditor",
        actorRoles: ["inventory_auditor"],
      },
    ],
  },
  {
    id: "adj_seed_002",
    data: {
      adjustmentNumber: "ADJ-2026-0402",
      warehouseCode: "WH_CENTRAL",
      reasonCategory: "DAMAGED_GOODS",
      adjustmentDate: "2026-12-14",
      currency: "USD",
      notes:
        "Forklift impact on Rack C-04; damaged actuators quarantined pending auditor sign-off.",
    },
    lines: {
      items: [
        {
          id: "adj_li_0402_1",
          sku: "ACT-LIN-900",
          description: "Brushless Servo Linear Actuator 24V",
          quantityRemoved: 2,
          unitCostCents: 68000,
        },
        {
          id: "adj_li_0402_2",
          sku: "PAL-EUR-120",
          description: "Heat-Treated ISPM-15 Export Pallets",
          quantityRemoved: 4,
          unitCostCents: 2800,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "submit_review",
        actorId: "actor_warehouse",
        actorRoles: ["warehouse"],
      },
    ],
  },
  {
    id: "adj_seed_003",
    data: {
      adjustmentNumber: "ADJ-2026-0403",
      warehouseCode: "WH_EAST",
      reasonCategory: "QA_SCRAP",
      adjustmentDate: "2026-12-17",
      currency: "USD",
      notes:
        "Draft QA scrap lot #QA-2026-88 — awaiting scale weight verification before submission.",
    },
    lines: {
      items: [
        {
          id: "adj_li_0403_1",
          sku: "SNS-THM-08",
          description: "Industrial PT1000 Temperature Probe",
          quantityRemoved: 5,
          unitCostCents: 8900,
        },
      ],
    },
    targetTransitions: [],
  },
];
