import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface CapitalContributionPersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const CAPITAL_CONTRIBUTION_PERSONAS: CapitalContributionPersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_legal_counsel",
    name: "Marcus Holloway",
    title: "Legal Counsel (Draft / Update / Cancel)",
    roles: ["legal_counsel"],
  },
  {
    id: "actor_board_member",
    name: "Evelyn Cho",
    title: "Board Member (Approve / Return / Cancel)",
    roles: ["board_member"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Record Wire Funding)",
    roles: ["treasurer"],
  },
];

export interface CapitalContributionSeedRecord {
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

export const CAPITAL_CONTRIBUTION_SEEDS: CapitalContributionSeedRecord[] = [
  {
    id: "cc_seed_001",
    data: {
      contributionNumber: "EQ-2026-001",
      investorName: "Founders Equity Collective",
      shareClass: "FOUNDER_COMMON",
      closingDate: "2026-01-15",
      currency: "USD",
      notes: "Opening founder common stock capitalization settled via incoming Fedwire.",
    },
    lines: {
      items: [
        {
          id: "ccli_001_1",
          certificateCode: "CS-2026-0001",
          description: "Founder Common Stock — Initial Charter Tranche A",
          sharesIssued: 500_000,
          pricePerShareCents: 12,
        },
        {
          id: "ccli_001_2",
          certificateCode: "CS-2026-0002",
          description: "Founder Common Stock — Co-Founder Subscription Tranche B",
          sharesIssued: 400_000,
          pricePerShareCents: 10,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "approve_board",
        actorId: "actor_board_member",
        actorRoles: ["board_member"],
      },
      {
        transitionId: "record_funding",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
    ],
  },
  {
    id: "cc_seed_002",
    data: {
      contributionNumber: "EQ-2026-002",
      investorName: "Redwood Seed Partners LP",
      shareClass: "SEED_PREFERRED",
      closingDate: "2026-12-20",
      currency: "USD",
      notes: "Board-approved Seed Preferred closing tranche awaiting wire settlement.",
    },
    lines: {
      items: [
        {
          id: "ccli_002_1",
          certificateCode: "SP-2026-0001",
          description: "Series Seed Preferred Stock — Institutional Closing Tranche",
          sharesIssued: 25_000,
          pricePerShareCents: 100,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "approve_board",
        actorId: "actor_board_member",
        actorRoles: ["board_member"],
      },
    ],
  },
];
