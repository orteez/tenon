import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface PrepaidExpensePersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const PREPAID_EXPENSE_PERSONAS: PrepaidExpensePersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_ap_clerk",
    name: "Marcus Webb",
    title: "Accounts Payable Clerk (Draft / Update / Cancel)",
    roles: ["ap_clerk"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Pay Upfront)",
    roles: ["treasurer"],
  },
  {
    id: "actor_accountant",
    name: "Sofia Reyes",
    title: "Staff Accountant (Amortize Period)",
    roles: ["accountant"],
  },
];

export interface PrepaidExpenseSeedRecord {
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

export const PREPAID_EXPENSE_SEEDS: PrepaidExpenseSeedRecord[] = [
  {
    id: "ppe_seed_001",
    data: {
      prepaidRef: "PPE-2026-001",
      vendorName: "Granite Mutual Insurance Co.",
      category: "INSURANCE",
      coverageStart: "2026-01-01",
      coverageEnd: "2026-06-30",
      currency: "USD",
      notes: "H1 general liability and property policy fully consumed and amortized.",
    },
    lines: {
      items: [
        {
          id: "ppeli_001_1",
          sku: "INS-GL-H1",
          description: "General Liability Policy Premium (H1 2026)",
          quantity: 1,
          unitPriceCents: 1_800_000,
        },
        {
          id: "ppeli_001_2",
          sku: "INS-PROP-H1",
          description: "Commercial Property Coverage Premium (H1 2026)",
          quantity: 1,
          unitPriceCents: 600_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "pay_upfront",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
      // Coverage 2026-01-01..2026-06-30 = 6 monthly installments of $4,000.00;
      // the 6th installment completes the schedule and moves the record to "amortized".
      ...Array.from({ length: 6 }, () => ({
        transitionId: "amortize_period",
        actorId: "actor_accountant",
        actorRoles: ["accountant"],
      })),
    ],
  },
  {
    id: "ppe_seed_002",
    data: {
      prepaidRef: "PPE-2026-002",
      vendorName: "Northwind Cloud Software",
      category: "SOFTWARE",
      coverageStart: "2026-10-01",
      coverageEnd: "2027-09-30",
      currency: "USD",
      notes: "Annual SaaS seat prepayment remitted via ACH; held in Prepaid Expenses.",
    },
    lines: {
      items: [
        {
          id: "ppeli_002_1",
          sku: "SAAS-SEAT-YR",
          description: "Collaboration Suite — Annual Seat License",
          quantity: 80,
          unitPriceCents: 45_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "pay_upfront",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
    ],
  },
  {
    id: "ppe_seed_003",
    data: {
      prepaidRef: "PPE-2026-003",
      vendorName: "Harborview Properties LLC",
      category: "RENT",
      coverageStart: "2027-01-01",
      coverageEnd: "2027-03-31",
      currency: "USD",
      notes: "Pending Q1 2027 office rent prepayment awaiting treasury release.",
    },
    lines: {
      items: [
        {
          id: "ppeli_003_1",
          sku: "RENT-HQ-MO",
          description: "Headquarters Office Lease — Monthly Rent",
          quantity: 3,
          unitPriceCents: 1_250_000,
        },
      ],
    },
    targetTransitions: [],
  },
];
