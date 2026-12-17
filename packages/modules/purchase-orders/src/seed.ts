import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface PurchaseOrderPersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const PURCHASE_ORDER_PERSONAS: PurchaseOrderPersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_buyer",
    name: "Marcus Chen",
    title: "Buyer (Draft / Submit / Cancel)",
    roles: ["buyer"],
  },
  {
    id: "actor_approver",
    name: "Priya Patel",
    title: "Department Approver (Approve / Reject)",
    roles: ["approver"],
  },
  {
    id: "actor_warehouse",
    name: "Devon Brooks",
    title: "Warehouse Receiver (Receive Goods)",
    roles: ["warehouse"],
  },
  {
    id: "actor_ap_clerk",
    name: "Sofia Alvarez",
    title: "AP Clerk (Post Vendor Bill)",
    roles: ["ap_clerk"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Disburse Payment)",
    roles: ["treasurer"],
  },
];

export interface PurchaseOrderSeedRecord {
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

export const PURCHASE_ORDER_SEEDS: PurchaseOrderSeedRecord[] = [
  {
    id: "po_seed_001",
    data: {
      poNumber: "PO-2026-1041",
      vendorName: "Precision CNC Components Ltd.",
      vendorCode: "VEND-104",
      costCenter: "MANUFACTURING",
      currency: "USD",
      expectedDeliveryDate: "2026-12-22",
      paymentTerms: "NET_30",
      notes: "Priority aluminum enclosures for Q1 production batch.",
    },
    lines: {
      items: [
        {
          id: "li_1041_1",
          sku: "ALU-HSG-400",
          description: "CNC Machined 6061 Aluminum Housing",
          quantity: 120,
          unitPriceCents: 4250,
        },
        {
          id: "li_1041_2",
          sku: "GSK-SIL-012",
          description: "IP67 Silicone Perimeter Gasket",
          quantity: 120,
          unitPriceCents: 375,
        },
      ],
    },
    targetTransitions: [
      { transitionId: "submit", actorId: "actor_buyer", actorRoles: ["buyer"] },
      { transitionId: "approve", actorId: "actor_approver", actorRoles: ["approver"] },
      { transitionId: "receive", actorId: "actor_warehouse", actorRoles: ["warehouse"] },
      { transitionId: "bill", actorId: "actor_ap_clerk", actorRoles: ["ap_clerk"] },
      { transitionId: "pay", actorId: "actor_treasurer", actorRoles: ["treasurer"] },
    ],
  },
  {
    id: "po_seed_002",
    data: {
      poNumber: "PO-2026-1042",
      vendorName: "Nordic Robotics & Actuators",
      vendorCode: "VEND-219",
      costCenter: "ENGINEERING",
      currency: "USD",
      expectedDeliveryDate: "2026-12-28",
      paymentTerms: "NET_60",
      notes: "Linear actuators for assembly line cell #3.",
    },
    lines: {
      items: [
        {
          id: "li_1042_1",
          sku: "ACT-LIN-900",
          description: "Brushless Servo Linear Actuator 24V",
          quantity: 14,
          unitPriceCents: 68000,
        },
        {
          id: "li_1042_2",
          sku: "DRV-MOD-24",
          description: "EtherCAT Motion Controller Module",
          quantity: 4,
          unitPriceCents: 31500,
        },
      ],
    },
    targetTransitions: [
      { transitionId: "submit", actorId: "actor_buyer", actorRoles: ["buyer"] },
      { transitionId: "approve", actorId: "actor_approver", actorRoles: ["approver"] },
      { transitionId: "receive", actorId: "actor_warehouse", actorRoles: ["warehouse"] },
    ],
  },
  {
    id: "po_seed_003",
    data: {
      poNumber: "PO-2026-1043",
      vendorName: "Pacific Packaging & Freight",
      vendorCode: "VEND-308",
      costCenter: "WAREHOUSE",
      currency: "USD",
      expectedDeliveryDate: "2027-01-04",
      paymentTerms: "NET_15",
      notes: "Awaiting department approval before dispatch.",
    },
    lines: {
      items: [
        {
          id: "li_1043_1",
          sku: "PAL-EUR-120",
          description: "Heat-Treated ISPM-15 Export Pallets",
          quantity: 80,
          unitPriceCents: 2800,
        },
        {
          id: "li_1043_2",
          sku: "BOX-COR-HD",
          description: "Double-Wall Corrugated Shipping Cartons",
          quantity: 500,
          unitPriceCents: 320,
        },
      ],
    },
    targetTransitions: [{ transitionId: "submit", actorId: "actor_buyer", actorRoles: ["buyer"] }],
  },
  {
    id: "po_seed_004",
    data: {
      poNumber: "PO-2026-1044",
      vendorName: "Helios Thermal Sensors Inc.",
      vendorCode: "VEND-412",
      costCenter: "OPERATIONS",
      currency: "USD",
      expectedDeliveryDate: "2027-01-10",
      paymentTerms: "NET_30",
      notes: "Draft replenishment order — edit line items or submit for approval.",
    },
    lines: {
      items: [
        {
          id: "li_1044_1",
          sku: "SNS-THM-08",
          description: "Industrial PT1000 Temperature Probe",
          quantity: 35,
          unitPriceCents: 8900,
        },
      ],
    },
    targetTransitions: [],
  },
];
