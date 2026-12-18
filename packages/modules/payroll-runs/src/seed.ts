import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface PayrollRunPersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const PAYROLL_RUN_PERSONAS: PayrollRunPersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_payroll_clerk",
    name: "Naomi Sato",
    title: "Payroll Clerk (Draft / Submit / Void)",
    roles: ["payroll_clerk"],
  },
  {
    id: "actor_cfo",
    name: "Julian Mercer",
    title: "CFO (Approve / Return / Void)",
    roles: ["cfo"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Disburse Payroll)",
    roles: ["treasurer"],
  },
];

export interface PayrollRunSeedRecord {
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

export const PAYROLL_RUN_SEEDS: PayrollRunSeedRecord[] = [
  {
    id: "pr_seed_001",
    data: {
      runNumber: "PAY-2026-22",
      payPeriodLabel: "2026-11 Biweekly #2",
      payDate: "2026-11-30",
      payFrequency: "BIWEEKLY",
      currency: "USD",
      notes: "Pilot team November biweekly payroll settled via ACH batch #ACH-20261130.",
    },
    lines: {
      items: [
        {
          id: "pli_22_1",
          department: "ENGINEERING",
          costCode: "ENG-100",
          headcount: 2,
          avgPayCents: 115_000,
        },
        {
          id: "pli_22_2",
          department: "OPERATIONS",
          costCode: "OPS-200",
          headcount: 2,
          avgPayCents: 65_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "submit_cfo",
        actorId: "actor_payroll_clerk",
        actorRoles: ["payroll_clerk"],
      },
      {
        transitionId: "approve_payroll",
        actorId: "actor_cfo",
        actorRoles: ["cfo"],
      },
      {
        transitionId: "disburse",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
    ],
  },
  {
    id: "pr_seed_002",
    data: {
      runNumber: "PAY-2026-23",
      payPeriodLabel: "2026-12 Biweekly #1",
      payDate: "2026-12-15",
      payFrequency: "BIWEEKLY",
      currency: "USD",
      notes: "CFO approved; queued for treasurer ACH release on pay date.",
    },
    lines: {
      items: [
        {
          id: "pli_23_1",
          department: "ENGINEERING",
          costCode: "ENG-100",
          headcount: 2,
          avgPayCents: 115_000,
        },
        {
          id: "pli_23_2",
          department: "MANUFACTURING",
          costCode: "MFG-300",
          headcount: 2,
          avgPayCents: 72_500,
        },
        {
          id: "pli_23_3",
          department: "SALES",
          costCode: "SLS-400",
          headcount: 1,
          avgPayCents: 55_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "submit_cfo",
        actorId: "actor_payroll_clerk",
        actorRoles: ["payroll_clerk"],
      },
      {
        transitionId: "approve_payroll",
        actorId: "actor_cfo",
        actorRoles: ["cfo"],
      },
    ],
  },
  {
    id: "pr_seed_003",
    data: {
      runNumber: "PAY-2026-24",
      payPeriodLabel: "2026-12 Biweekly #2",
      payDate: "2026-12-30",
      payFrequency: "BIWEEKLY",
      currency: "USD",
      notes: "Draft year-end pilot payroll run — review department headcount before submission.",
    },
    lines: {
      items: [
        {
          id: "pli_24_1",
          department: "OPERATIONS",
          costCode: "OPS-200",
          headcount: 2,
          avgPayCents: 70_000,
        },
        {
          id: "pli_24_2",
          department: "G_AND_A",
          costCode: "GNA-500",
          headcount: 2,
          avgPayCents: 67_500,
        },
      ],
    },
    targetTransitions: [],
  },
];
