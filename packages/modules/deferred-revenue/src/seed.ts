import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface DeferredRevenuePersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const DEFERRED_REVENUE_PERSONAS: DeferredRevenuePersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_billing_ops",
    name: "Devon Park",
    title: "Billing Operations (Draft / Update / Cancel)",
    roles: ["billing_ops"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Collect Upfront Payment)",
    roles: ["treasurer"],
  },
  {
    id: "actor_rev_acct",
    name: "Priya Nair",
    title: "Revenue Accountant (Recognize Monthly Revenue)",
    roles: ["revenue_accountant"],
  },
];

export interface DeferredRevenueSeedRecord {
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

export const DEFERRED_REVENUE_SEEDS: DeferredRevenueSeedRecord[] = [
  {
    id: "def_seed_001",
    data: {
      contractRef: "DEF-2026-001",
      customerName: "Helios Analytics Corp.",
      billingCycle: "QUARTERLY",
      servicePeriodStart: "2026-01-01",
      servicePeriodEnd: "2026-03-31",
      currency: "USD",
      notes: "Q1 prepaid enterprise SaaS subscription fully delivered and recognized.",
    },
    lines: {
      items: [
        {
          id: "defli_001_1",
          sku: "SAAS-ENT-Q",
          description: "Enterprise Platform Subscription (Q1 2026)",
          quantity: 1,
          unitPriceCents: 3_600_000,
        },
        {
          id: "defli_001_2",
          sku: "SAAS-SSO-Q",
          description: "SAML SSO & Audit Retention Add-On (Q1 2026)",
          quantity: 1,
          unitPriceCents: 600_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "collect_upfront",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
      // Q1 service period (Jan-Mar) = 3 straight-line installments of $14,000;
      // the third completes the schedule to "recognized".
      ...Array.from({ length: 3 }, () => ({
        transitionId: "recognize_period",
        actorId: "actor_rev_acct",
        actorRoles: ["revenue_accountant"],
      })),
    ],
  },
  {
    id: "def_seed_002",
    data: {
      contractRef: "DEF-2026-002",
      customerName: "Kestrel Logistics Systems",
      billingCycle: "ANNUAL",
      servicePeriodStart: "2026-10-01",
      servicePeriodEnd: "2027-09-30",
      currency: "USD",
      notes: "Annual SaaS seat prepayment collected via ACH; held in Deferred Revenue.",
    },
    lines: {
      items: [
        {
          id: "defli_002_1",
          sku: "SAAS-PRO-YR",
          description: "Tenon Cloud Platform — Annual Seat License",
          quantity: 120,
          unitPriceCents: 100_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "collect_upfront",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
    ],
  },
  {
    id: "def_seed_003",
    data: {
      contractRef: "DEF-2026-003",
      customerName: "Bramwell Biotech Ltd.",
      billingCycle: "ANNUAL",
      servicePeriodStart: "2027-01-01",
      servicePeriodEnd: "2027-12-31",
      currency: "USD",
      notes: "Pending upfront payment collection for FY2027 annual governance contract.",
    },
    lines: {
      items: [
        {
          id: "defli_003_1",
          sku: "SAAS-ENT-YR",
          description: "Enterprise Governance Suite — Annual License",
          quantity: 1,
          unitPriceCents: 8_400_000,
        },
        {
          id: "defli_003_2",
          sku: "SVC-ONBOARD",
          description: "Dedicated Implementation & Migration Package",
          quantity: 1,
          unitPriceCents: 1_200_000,
        },
      ],
    },
    targetTransitions: [],
  },
];
