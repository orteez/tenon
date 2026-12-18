import type { RecordData, RecordLines } from "@tenon/manifest-sdk";

export interface SalesInvoicePersona {
  id: string;
  name: string;
  title: string;
  roles: string[];
}

export const SALES_INVOICE_PERSONAS: SalesInvoicePersona[] = [
  {
    id: "actor_finance_mgr",
    name: "Elena Vance",
    title: "Finance Manager (All Transitions)",
    roles: ["finance_manager"],
  },
  {
    id: "actor_ar_clerk",
    name: "Hannah Park",
    title: "AR Clerk (Draft / Issue / Dispute / Void)",
    roles: ["ar_clerk"],
  },
  {
    id: "actor_sales_ops",
    name: "Mateo Rivera",
    title: "Sales Operations (Draft / Dispute / Void)",
    roles: ["sales_ops"],
  },
  {
    id: "actor_billing_approver",
    name: "Claire Beaumont",
    title: "Billing Approver (Issue / Resolve Dispute)",
    roles: ["billing_approver"],
  },
  {
    id: "actor_treasurer",
    name: "Liam O'Connor",
    title: "Treasurer (Record Payment)",
    roles: ["treasurer"],
  },
];

export interface SalesInvoiceSeedRecord {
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

export const SALES_INVOICE_SEEDS: SalesInvoiceSeedRecord[] = [
  {
    id: "si_seed_001",
    data: {
      invoiceNumber: "INV-2026-2041",
      customerName: "Meridian Logistics Group",
      customerCode: "CUST-108",
      department: "ENTERPRISE",
      currency: "USD",
      dueDate: "2026-12-15",
      paymentTerms: "NET_30",
      notes: "Annual enterprise platform license and onboarding deployment.",
    },
    lines: {
      items: [
        {
          id: "sli_2041_1",
          sku: "ENT-PLAT-YR",
          description: "Enterprise Core Platform Subscription (Annual)",
          quantity: 1,
          unitPriceCents: 480_000,
        },
        {
          id: "sli_2041_2",
          sku: "PRO-IMPL-HR",
          description: "Dedicated Solutions Architecture Onboarding",
          quantity: 20,
          unitPriceCents: 22_500,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "issue",
        actorId: "actor_billing_approver",
        actorRoles: ["billing_approver"],
      },
      {
        transitionId: "record_payment",
        actorId: "actor_treasurer",
        actorRoles: ["treasurer"],
      },
    ],
  },
  {
    id: "si_seed_002",
    data: {
      invoiceNumber: "INV-2026-2042",
      customerName: "Northstar Biomedical Systems",
      customerCode: "CUST-214",
      department: "MID_MARKET",
      currency: "USD",
      dueDate: "2027-01-12",
      paymentTerms: "NET_30",
      notes: "Q4 multi-site compliance module rollout; customer PO #NBS-8841.",
    },
    lines: {
      items: [
        {
          id: "sli_2042_1",
          sku: "MOD-COMP-ST",
          description: "Compliance & Audit Pack Seat License",
          quantity: 45,
          unitPriceCents: 8_500,
        },
        {
          id: "sli_2042_2",
          sku: "SUP-PREM-Q",
          description: "24/7 Priority SLA Support Retainer",
          quantity: 1,
          unitPriceCents: 125_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "issue",
        actorId: "actor_ar_clerk",
        actorRoles: ["ar_clerk"],
      },
    ],
  },
  {
    id: "si_seed_003",
    data: {
      invoiceNumber: "INV-2026-2043",
      customerName: "Apex Channel Partners LLC",
      customerCode: "CUST-305",
      department: "PARTNER",
      currency: "USD",
      dueDate: "2027-01-05",
      paymentTerms: "NET_15",
      notes: "Reseller seat bundle for Q4 channel expansion.",
    },
    lines: {
      items: [
        {
          id: "sli_2043_1",
          sku: "PRT-SEAT-50",
          description: "Partner Reseller Bundle (50 Active Seats)",
          quantity: 3,
          unitPriceCents: 95_000,
        },
        {
          id: "sli_2043_2",
          sku: "TRN-CERT-01",
          description: "Channel Certification Workshop",
          quantity: 2,
          unitPriceCents: 35_000,
        },
      ],
    },
    targetTransitions: [
      {
        transitionId: "issue",
        actorId: "actor_billing_approver",
        actorRoles: ["billing_approver"],
      },
      {
        transitionId: "flag_dispute",
        actorId: "actor_sales_ops",
        actorRoles: ["sales_ops"],
        reason: "Customer requested verification of Q4 partner tier discount on seat bundle.",
      },
    ],
  },
  {
    id: "si_seed_004",
    data: {
      invoiceNumber: "INV-2026-2044",
      customerName: "Harborview Craft Roasters",
      customerCode: "CUST-419",
      department: "SMB",
      currency: "USD",
      dueDate: "2027-01-20",
      paymentTerms: "DUE_ON_RECEIPT",
      notes: "Draft invoice awaiting final hardware installation sign-off.",
    },
    lines: {
      items: [
        {
          id: "sli_2044_1",
          sku: "SMB-CORE-MO",
          description: "SMB Operations Suite (Annual Prepay)",
          quantity: 12,
          unitPriceCents: 4_900,
        },
      ],
    },
    targetTransitions: [],
  },
];
