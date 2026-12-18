import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface ExpenseReportPersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const EXPENSE_REPORT_PERSONAS: ExpenseReportPersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_employee",
    name: "Jordan Taylor",
    title: "Employee (Draft / Submit / Reject)",
    roles: ["employee"],
  },
  {
    id: "actor_manager",
    name: "Priya Patel",
    title: "Department Manager (Approve / Return / Reject)",
    roles: ["manager"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Disburse Reimbursement)",
    roles: ["treasurer"],
  },
];

export interface ExpenseReportSeedRecord {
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

export const EXPENSE_REPORT_SEEDS: ExpenseReportSeedRecord[] = [
  {
    id: "exp_seed_001",
    data: {
      reportNumber: "EXP-2026-3001",
      employeeName: "Jordan Taylor",
      employeeCode: "EMP-112",
      department: "SALES",
      currency: "USD",
      submittedDate: "2026-12-04",
      notes: "Q4 enterprise client summit in Chicago; receipts attached for airfare and hotel.",
    },
    lines: {
      items: [
        {
          id: "eli_3001_1",
          category: "TRAVEL",
          merchant: "United Airlines",
          quantity: 1,
          unitAmountCents: 64_200,
        },
        {
          id: "eli_3001_2",
          category: "LODGING",
          merchant: "The Langham Chicago",
          quantity: 3,
          unitAmountCents: 31_500,
        },
        {
          id: "eli_3001_3",
          category: "MEALS",
          merchant: "Bavette's Bar & Boeuf",
          quantity: 1,
          unitAmountCents: 24_800,
        },
      ],
    },
    targetTransitions: [
      { transitionId: "submit", actorId: "actor_employee", actorRoles: ["employee"] },
      { transitionId: "approve", actorId: "actor_manager", actorRoles: ["manager"] },
      { transitionId: "reimburse", actorId: "actor_treasurer", actorRoles: ["treasurer"] },
    ],
  },
  {
    id: "exp_seed_002",
    data: {
      reportNumber: "EXP-2026-3002",
      employeeName: "Avery Lin",
      employeeCode: "EMP-204",
      department: "ENGINEERING",
      currency: "USD",
      submittedDate: "2026-12-11",
      notes: "On-site data center migration travel and hardware test adapters.",
    },
    lines: {
      items: [
        {
          id: "eli_3002_1",
          category: "TRAVEL",
          merchant: "Delta Air Lines",
          quantity: 1,
          unitAmountCents: 51_800,
        },
        {
          id: "eli_3002_2",
          category: "EQUIPMENT",
          merchant: "Anker Direct Hardware",
          quantity: 2,
          unitAmountCents: 14_500,
        },
        {
          id: "eli_3002_3",
          category: "SOFTWARE",
          merchant: "JetBrains s.r.o.",
          quantity: 1,
          unitAmountCents: 28_900,
        },
      ],
    },
    targetTransitions: [
      { transitionId: "submit", actorId: "actor_employee", actorRoles: ["employee"] },
      { transitionId: "approve", actorId: "actor_manager", actorRoles: ["manager"] },
    ],
  },
  {
    id: "exp_seed_003",
    data: {
      reportNumber: "EXP-2026-3003",
      employeeName: "Nadia Okafor",
      employeeCode: "EMP-318",
      department: "OPERATIONS",
      currency: "USD",
      submittedDate: "2026-12-16",
      notes: "Regional warehouse audit travel and team working lunch.",
    },
    lines: {
      items: [
        {
          id: "eli_3003_1",
          category: "LODGING",
          merchant: "Marriott Downtown Austin",
          quantity: 2,
          unitAmountCents: 22_400,
        },
        {
          id: "eli_3003_2",
          category: "MEALS",
          merchant: "Sweetgreen Catering",
          quantity: 1,
          unitAmountCents: 13_600,
        },
      ],
    },
    targetTransitions: [
      { transitionId: "submit", actorId: "actor_employee", actorRoles: ["employee"] },
    ],
  },
];
