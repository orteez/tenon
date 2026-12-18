# Security Policy

## Supported Versions

Because **tenon** is under active pre-1.0 development, security fixes are applied to the latest minor release line and `main`:

| Version | Supported |
| --- | --- |
| `0.4.x` (`main`) | Yes |
| `< 0.4.0` | No — please upgrade to the latest release |

## Reporting a Vulnerability

**Do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, please report suspected vulnerabilities privately via GitHub Security Advisories:

- **Private Advisory Portal:** [https://github.com/orteez/tenon/security/advisories/new](https://github.com/orteez/tenon/security/advisories/new)

### What to Include

To help us reproduce and remediate the issue quickly, please include:

1. A clear description of the vulnerability and the affected package or endpoint (e.g., `@tenon/kernel`, `@tenon/api`, `@tenon/web`, or a specific vertical module).
2. Step-by-step reproduction instructions, proof-of-concept request/payload, or a failing deterministic `fast-check` seed if applicable.
3. The security impact (e.g., RBAC bypass, double-entry ledger imbalance, fiscal period lock bypass, audit log tampering, or XSS/injection).
4. Any suggested mitigation or patch if you have one.

### Response & Disclosure Timeline

- **Acknowledgement:** Within **72 hours** of receiving a report.
- **Triage & Assessment:** Within **7 days**, including confirmation of severity and remediation plan.
- **Fix & Coordinated Disclosure:** Patches are developed privately, gated against the full deterministic invariant suite (`bun run ci && bun run build:web`), and released alongside a security advisory and `CHANGELOG.md` entry once a fix is available.

## Immutable Kernel Security Boundaries

**tenon** is architected so that security and financial integrity never depend on UI clients or agent-generated vertical modules. The following invariants are enforced exclusively inside the immutable `@tenon/kernel` and PostgreSQL schema:

1. **Double-Entry General Ledger Integrity (`packages/kernel/src/ledger.ts`, `schema.ts`):**
   - Monetary values are stored strictly as positive safe integers in minor units (`amount_cents BIGINT CHECK (amount_cents > 0)`), preventing floating-point rounding drift and negative-amount manipulation.
   - Every journal entry requires at least two lines, active Chart of Accounts codes, and `SUM(debits) === SUM(credits)` before commit.
   - Posted journal entries and lines are strictly append-only—never updated or deleted. Corrections occur exclusively through RBAC-gated 1:1 mirrored reversing entries (`reversed_entry_id UNIQUE`).
2. **Server-Side RBAC Enforcement (`packages/kernel/src/rbac.ts`, `engine.ts`):**
   - Every record read, create, update, state transition, journal reversal, and fiscal period close checks actor roles server-side against the authoritative manifest or kernel policy before mutating persisted state (`RbacError`, HTTP `403`).
   - UI shells (`apps/web`, `apps/desktop`, `apps/mobile`) treat role hiding strictly as UX ergonomics, never as a security boundary.
3. **Fiscal Period Locks & Permanent Close (`packages/kernel/src/ledger.ts`):**
   - All ledger-posting transitions and reversals resolve `postingDate` against `fiscal_periods` inside the database transaction and abort with `PeriodLockedError` (HTTP `423`) when a period is `locked` or `closed`.
   - Once a period is closed (`closeFiscalPeriod`), its `status: "closed"` seal is permanent and cannot be reopened.
4. **Atomic Audit Trail & Transactional Outbox (`packages/kernel/src/engine.ts`, `outbox.ts`):**
   - Record state changes, optimistic version increments, balanced journal entries, append-only `audit_logs`, and `outbox_events` execute in a single PostgreSQL transaction—preventing partial writes, ghost events, or unlogged state mutations.
5. **Strict Vertical Module & Shell Isolation:**
   - Modules under `packages/modules/*` are purely declarative `ModuleManifest` definitions with zero custom SQL migrations, zero HTTP handlers, and zero direct database access.
   - Any security bypass of these boundaries—including bypassing guards, mutating terminal records, or breaking `assertKernelInvariants()`—is treated as a high-severity vulnerability.

## Production Deployment Hardening

When deploying `@tenon/api` outside local development:

- **Replace Development Actor Headers with Authenticated Identity:** The built-in `x-tenon-actor-id` and `x-tenon-actor-roles` headers are intended strictly for local development, deterministic simulation, and deployments behind a trusted authentication/OIDC gateway that strips and re-signs identity headers. Never expose `@tenon/api` directly to untrusted networks without authentication middleware.
- **Restrict CORS Origins:** Set `TENON_CORS_ORIGIN` to explicit trusted origin(s) rather than the local `"*"` default.
- **Disable Demo Seeding:** Set `TENON_SEED_ON_START=false` in production environments.
- **Secure PostgreSQL Transport & Credentials:** Use strong, non-default database credentials, least-privilege PostgreSQL roles, and TLS (`sslmode=require`) for `DATABASE_URL`.
