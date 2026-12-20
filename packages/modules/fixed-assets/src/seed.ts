import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface FixedAssetPersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const FIXED_ASSET_PERSONAS: FixedAssetPersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_asset_custodian",
    name: "Nadia Kowalski",
    title: "Asset Custodian (Draft / Edit / Cancel)",
    roles: ["asset_custodian"],
  },
  {
    id: "actor_accountant",
    name: "David Okafor",
    title: "Accountant (Capitalize / Depreciate / Dispose)",
    roles: ["accountant"],
  },
];

export interface FixedAssetSeedRecord {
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

// fa_seed_001 capitalizes $18,000.00 over 60 months, so its single `depreciate_period`
// run posts exactly $300.00 (DR 6300 / CR 1510) and the asset stays `active`.
// Seeded GL totals: 1500 $24,400.00, 1000 -$24,400.00, 1510 $300.00 credit, 6300 $300.00.
export const FIXED_ASSET_SEEDS: FixedAssetSeedRecord[] = [
  {
    id: "fa_seed_001",
    data: {
      assetTag: "FA-2026-001",
      assetName: "5-Axis CNC Machining Center",
      assetCategory: "MACHINERY",
      inServiceDate: "2026-10-01",
      usefulLifeMonths: 60,
      currency: "USD",
      notes: "Installed in Bay 4 with precision coolant filtration and optical tool probe.",
    },
    lines: {
      items: [
        {
          id: "fai_001_1",
          serialNumber: "CNC-5AX-88410",
          component: "5-Axis Vertical Machining Spindle Frame",
          quantity: 1,
          unitCostCents: 1_550_000,
        },
        {
          id: "fai_001_2",
          serialNumber: "CNC-CTL-88411",
          component: "CNC Motion Controller & Optical Probe Kit",
          quantity: 1,
          unitCostCents: 250_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "capitalize",
        actorId: "actor_accountant",
        actorRoles: ["accountant"],
      },
      {
        transitionId: "depreciate_period",
        actorId: "actor_accountant",
        actorRoles: ["accountant"],
      },
    ],
  },
  {
    id: "fa_seed_002",
    data: {
      assetTag: "FA-2026-002",
      assetName: "GPU Compute Rack",
      assetCategory: "COMPUTE_HARDWARE",
      inServiceDate: "2026-11-15",
      usefulLifeMonths: 36,
      currency: "USD",
      notes: "Data center Row B rack 12 dedicated to model training and simulation workloads.",
    },
    lines: {
      items: [
        {
          id: "fai_002_1",
          serialNumber: "GPU-ND-4401",
          component: "4U Dual-Socket GPU Compute Node",
          quantity: 2,
          unitCostCents: 280_000,
        },
        {
          id: "fai_002_2",
          serialNumber: "NET-TOR-4402",
          component: "42U Rack Enclosure & 100GbE ToR Switch",
          quantity: 1,
          unitCostCents: 80_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "capitalize",
        actorId: "actor_finance_mgr",
        actorRoles: ["finance_manager"],
      },
    ],
  },
  {
    id: "fa_seed_003",
    data: {
      assetTag: "FA-2026-003",
      assetName: "Warehouse Pallet Wrapper",
      assetCategory: "FACILITY_EQUIPMENT",
      inServiceDate: "2027-01-05",
      usefulLifeMonths: 60,
      currency: "USD",
      notes: "Draft fixed asset awaiting commissioning inspection prior to capitalization.",
    },
    lines: {
      items: [
        {
          id: "fai_003_1",
          serialNumber: "WRP-TRN-710",
          component: "Semi-Automatic Turntable Stretch Wrapper",
          quantity: 1,
          unitCostCents: 350_000,
        },
        {
          id: "fai_003_2",
          serialNumber: "WRP-RMP-711",
          component: "Heavy-Duty Forklift Loading Ramp & Scale",
          quantity: 1,
          unitCostCents: 70_000,
        },
      ],
    },
    targetTransitions: [],
  },
];
