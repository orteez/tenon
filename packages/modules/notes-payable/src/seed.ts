import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface NotesPayablePersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const NOTES_PAYABLE_PERSONAS: NotesPayablePersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_loan_officer",
    name: "Rafael Ortiz",
    title: "Loan Officer (Draft / Update / Cancel)",
    roles: ["loan_officer"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Fund / Pay Interest / Repay)",
    roles: ["treasurer"],
  },
];

export interface NotesPayableSeedRecord {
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

export const NOTES_PAYABLE_SEEDS: NotesPayableSeedRecord[] = [
  {
    id: "np_seed_001",
    data: {
      noteRef: "NP-2026-001",
      lenderName: "First Meridian Bank, N.A.",
      facilityType: "TERM_LOAN",
      annualRateBps: 725,
      fundingDate: "2026-03-01",
      maturityDate: "2031-02-28",
      currency: "USD",
      interestPaymentCents: 453_125,
      notes:
        "Five-year senior secured term loan; quarterly interest, bullet principal at maturity.",
    },
    lines: {
      tranches: [
        {
          id: "npt_001_1",
          trancheCode: "TL-A",
          description: "Senior Secured Term Loan A — Initial Draw",
          quantity: 1,
          unitAmountCents: 25_000_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "fund_loan",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
      {
        transitionId: "pay_interest",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
    ],
  },
  {
    id: "np_seed_002",
    data: {
      noteRef: "NP-2026-002",
      lenderName: "Harborline Equipment Finance",
      facilityType: "EQUIPMENT_NOTE",
      annualRateBps: 600,
      fundingDate: "2026-01-15",
      maturityDate: "2026-10-15",
      currency: "USD",
      interestPaymentCents: 90_000,
      notes: "Short-term equipment note for CNC line; interest settled and principal repaid early.",
    },
    lines: {
      tranches: [
        {
          id: "npt_002_1",
          trancheCode: "EQ-1",
          description: "5-Axis CNC Machining Center Financing",
          quantity: 1,
          unitAmountCents: 4_200_000,
        },
        {
          id: "npt_002_2",
          trancheCode: "EQ-2",
          description: "Tooling & Installation Financing",
          quantity: 1,
          unitAmountCents: 1_800_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "fund_loan",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
      {
        transitionId: "pay_interest",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
      {
        transitionId: "repay_loan",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
    ],
  },
  {
    id: "np_seed_003",
    data: {
      noteRef: "NP-2026-003",
      lenderName: "Cascade Commercial Credit Union",
      facilityType: "LINE_OF_CREDIT",
      annualRateBps: 900,
      fundingDate: "2027-01-05",
      maturityDate: "2027-12-31",
      currency: "USD",
      interestPaymentCents: 26_250,
      notes: "Pending revolving line-of-credit draw for Q1 2027 working capital.",
    },
    lines: {
      tranches: [
        {
          id: "npt_003_1",
          trancheCode: "LOC-D1",
          description: "Revolving Credit Facility — Draw #1",
          quantity: 1,
          unitAmountCents: 3_500_000,
        },
      ],
    },
    targetTransitions: [],
  },
];
