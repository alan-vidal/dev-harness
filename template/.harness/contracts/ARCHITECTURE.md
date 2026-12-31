---
name: modular-monolith-architecture-ssot
version: 2.0.0
role: Immutable contract for 11-layer topology, modular monolith boundaries, split barrels, IAM, errors, async events, AI isolation, and data isolation
immutable_contract: true
authority: "Immutable - Read-only for all agents and skills"
orchestrator: ./.harness/AGENT.md
related_contracts:
  engineering: ./.harness/contracts/STACK.md
  database_backup: ./.harness/contracts/DATABASE_BACKUP.md
  stack_adjustment: ./docs/STACK_ADJUSTMENT.md
  product_module: ./.harness/contracts/PRD_MODULO.md
supported_levels:
  - level-2-saas-web
  - level-3-high-concurrency-ai
context_injection_scope:
  - phase_2_scaffolding (Level 2 and Level 3 only)
  - phase_4_builder (Level 2 and Level 3 only)
  - phase_5_auditor (Level 2 and Level 3 only)
escalation_tag: "[ESCALATION_REQUIRED]"
---

# Modular Monolith & 11-Layer Architecture Contract (`.harness/contracts/ARCHITECTURE.md`)

Applies **exclusively to Level 2 and Level 3 projects**. Omit this file in **Level 1** (Astro minimal structure in `./.harness/contracts/STACK.md`) and never inject it into `SA1_DESIGN`, `SA2_DESIGN`, `SA3_DESIGN`, or `SA_QA`.

---

## 1. Canonical 11-Layer-to-Path Mapping (Level 2 & Level 3)

Every file MUST belong to exactly one layer and path. If a file spans two rows, split it.

| # | Layer | Level 2 Path (SvelteKit + Bun) | Level 3 Path (Go Backend + Frontend) | Allowed Responsibility | Explicitly Forbidden |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | **Presentation (UI)** | `src/routes/**/*.svelte`, `src/lib/components/**`, `modules/<d>/client.ts` | `frontend/src/**` | Rendering, local UI state, A11y, i18n formatting. | SQL, direct DB/SDK calls, domain invariants, env secrets, importing server barrels. |
| 2 | **Edge / Transport Middleware** | `src/hooks.server.ts`, `shared/http/middleware/` | `internal/transport/middleware/` | Rate-limit, CORS, security headers, `requestId`, session extraction. | Business rules, SQL queries, HTML rendering. |
| 3 | **Application / Controllers** | `src/routes/**/+server.ts`, `+page.server.ts` (thin adapters); `src/server/workflows/` (cross-module); `modules/<d>/application/` | `internal/transport/http/`, `internal/workflows/`, `internal/modules/<d>/application/` | Zod input parsing, IAM check via `ActorContext`, use-case orchestration, error-to-HTTP mapping. | Raw SQL, UI markup, importing foreign `infrastructure/`. |
| 4 | **Domain (Business Core)** | `modules/<d>/domain/` | `internal/modules/<d>/domain/` | Pure entities, Value Objects, state machines, invariants, domain errors. | Imports from `infrastructure/`, `src/`, Svelte, HTTP, Drizzle/`pgx`, or `process.env`. |
| 5 | **Integration & Async Events** | `shared/events/` (typed bus/outbox); `modules/<d>/infrastructure/adapters/`; `src/routes/api/webhooks/` | `internal/shared/events/`, `internal/workers/`, `internal/modules/<d>/infrastructure/adapters/` | External APIs (payments, email), webhooks (signature check -> command/event), async jobs, idempotency. | Blocking HTTP with slow I/O; raw SQL inside webhook routes. |
| 6 | **Persistence (Data Access)** | `modules/<d>/infrastructure/{schema,repository}.ts`; `shared/database/{client,views}/` | `internal/modules/<d>/infrastructure/sqlc/` | Parameterized SQL, Drizzle/`sqlc` repos, local transactions, approved read-only views. | Cross-module `JOIN`s, cross-module `FOREIGN KEY`s, workflow orchestration. |
| 7 | **Security & IAM** | `shared/auth/context.ts` (types/guards only); `modules/core/` (identity, RBAC, `audit_logs`) | `internal/shared/auth/`, `internal/modules/core/` | `ActorContext` contract, RBAC evaluation, session/token verification, audit trail. | Passing raw HTTP `Request`/`Cookies` into `application/` or `domain/`. |
| 8 | **Observability & Errors** | `shared/errors/`, `shared/logger/`, `shared/observability/` | `internal/shared/errors/`, `internal/shared/logger/`, `internal/shared/observability/` | Typed error taxonomy, structured JSON logger with `requestId` & PII redaction, OpenTelemetry (OTLP metrics/traces), `/healthz`. | Empty `catch {}`; leaking stack traces or PII to clients/logs. |
| 9 | **Cache & Performance** | `shared/cache/` (optional `CachePort`); `shared/flags/` (optional `FeatureFlagPort`); batch facade queries (`getByIds`) | `internal/shared/cache/`, `internal/shared/flags/` | Explicit TTL cache, HTTP `Cache-Control`, N+1-free batch reads, safe feature flag evaluation. | Implicit mutable globals; cross-module cache key collisions. |
| 10 | **Intelligence / AI** | `modules/ai/` (or `shared/ai/` port + versioned `prompts/`) | `internal/modules/ai/` | LLM adapter, prompt templates, Zod output validation, timeouts, fallback, token/cost logs. | Calling LLM SDKs from `domain/` or `src/routes/`; unvalidated LLM output mutating DB. |
| 11 | **Infrastructure & DevOps** | `shared/config/env.ts` (Zod env boot check), `Dockerfile`, `docker-compose.yml`, `.github/workflows/` | Same + `cmd/api/main.go` | Startup env validation, containers, CI/CD, migrations, `semantic-release`. | Reading `process.env` outside `shared/config/env.ts`. |

---

## 2. Internal Module Anatomy & Strict Dependency Direction

```text
modules/<domain>/
├── index.ts                 # [PUBLIC — SERVER ONLY] Commands, Queries, Batch Queries, server DTOs
├── client.ts                # [PUBLIC — CLIENT SAFE] DTOs, Zod schemas, constants, pure helpers, re-exported UI
├── ui/                      # [PRIVATE — OPTIONAL] Module-local .svelte components (exported only via client.ts)
├── contracts/schemas.ts     # [PUBLIC] Plain DTOs, Event payloads, and Zod schemas (.trim() before format checks)
├── domain/model.ts          # [PRIVATE] Pure entities, Value Objects, invariants
├── application/             # [PRIVATE] Module use cases (accepts ActorContext + optional repo DI)
├── infrastructure/          # [PRIVATE] schema.ts, repository.ts, seed.ts, external adapters
└── tests/                   # [PRIVATE] unit/ (domain + application with fakes), integration/ (db-test)
```

*(In Level 3 Go, `modules/<domain>/` maps to `internal/modules/<domain>/` with exported package functions at the module root.)*

### Compact Module Mode (Anti-Overengineering for Simple CRUDs)
For simple CRUD, catalog, or read-model modules with **zero complex state machines or rich domain invariants**, keep code flat and easy to debug using **4 files**:
```text
modules/<simple-domain>/
├── index.ts      # [PUBLIC — SERVER ONLY] Commands, Queries, Batch getByIds
├── client.ts     # [PUBLIC — CLIENT SAFE] DTOs, Zod schemas, pure helpers
├── schema.ts     # [PRIVATE] Drizzle table definition + B-Tree FK indexes + timestamps
└── service.ts    # [PRIVATE] CRUD + requirePermission + guarded() (expand to domain/application/infrastructure once > 250 LOC)
```
Compact modules obey the exact same split-barrel, RBAC, Zod, error taxonomy, and DAG rules. Proactively promote to the full 6-folder anatomy once `service.ts > 250 LOC` or rich domain invariants emerge.

### Macro & Micro Dependency Rules (Verified by `dev-harness check --arch`)
1. **Macro:** `Presentation -> Edge/Controllers -> Modules (Server Facade) -> Shared`
2. **Micro (inside `modules/<domain>/`):**
   - `domain/` imports ONLY `shared/errors` and pure stdlib.
   - `application/` imports `domain/`, `contracts/`, `shared/auth/context`, `shared/events`, and repository/adapter interfaces (never concrete foreign schemas).
   - `infrastructure/` implements repository/adapter interfaces using `domain/` and `shared/database`.
   - `client.ts` (and `.svelte` files) imports ONLY `contracts/`, pure helpers, and `src/lib/components/`. **Never** imports `application/`, `infrastructure/`, or `modules/<domain>/index.ts`.
3. **Unified Split Barrel Rule (Zero Deep Imports):**
   - Server code imports ONLY from `$modules/<domain>` (`modules/<domain>/index.ts`).
   - Client/UI code imports ONLY from `$modules/<domain>/client` (`modules/<domain>/client.ts`).
   - Deep imports into `domain/`, `application/`, or `infrastructure/` from outside the owning module are **strictly forbidden** (only `drizzle.config.ts` may glob `modules/*/infrastructure/schema.ts` for migration generation).
4. **Acyclic Graph (DAG):** Zero circular imports across `modules/`.

---

## 3. Inter-Module Communication, IAM & Error Contracts

### 3.1. Deterministic Interaction Tie-Breaker

| Need | Mandatory Mechanism | Forbidden |
| :--- | :--- | :--- |
| **Read data from 1 module** | Call `Query` or batch `getByIds(ids)` on `modules/<other>/index.ts`. | Deep import or cross-module SQL `JOIN`. |
| **Aggregate across 2+ modules** | Compose DTOs in `src/server/workflows/<name>.ts` using batch queries (or approved read-only SQL View in `shared/database/views/`). | N+1 loops over facades; creating a module cycle. |
| **Cross-module side effect (email, audit, billing reaction)** | Emit a typed **Domain Event** via `shared/events/` (use Outbox pattern in PostgreSQL when durability is required). | Synchronous Command chaining across local transactions. |
| **Strict synchronous Command across 2+ modules** | Orchestrate in `src/server/workflows/<name>.ts` with explicit idempotency key or compensating action. | Sharing a single DB transaction across foreign module tables. |

### 3.2. Cross-Cutting IAM, Sessions & Web Security Baseline
- **Authentication & Passwords:** Hash passwords exclusively with `Bun.password.hash` (`argon2id`). Store session tokens hashed (SHA-256) with explicit idle + absolute TTL, rotate session ID on login/privilege change, and support immediate revocation.
- **Secure Cookies & CSRF:** Issue session cookies with `HttpOnly`, `Secure` (prod), `SameSite=Lax|Strict`, and `__Host-` prefix when applicable. Enforce CSRF protection (`Origin` validation + `SameSite` or double-submit token).
- **Edge Security (`src/hooks.server.ts` / Go middleware):** Enforce explicit CORS allowlist (never `*` with credentials), rate-limiting on `/login`, recovery, and public APIs, and the 4 mandatory headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` / `frame-ancestors`, `Referrer-Policy: strict-origin-when-cross-origin`). Keep a **single source of truth for CSP** (when SvelteKit 3 manages HTML CSP via `vite.config.ts` `csp.mode: "auto"`, apply fallback CSP in `shared/http/security-headers.ts` only when `!response.headers.has("Content-Security-Policy")`).
- **RBAC (`ActorContext`):** Attach immutable `ActorContext` (`{ actorId, permissions, tenantId, requestId }`) from `shared/auth/context.ts` and enforce atomic permissions (`requirePermission(actor, "<module>:<action>")` in `application/`, `hasPermission` in UI). **Forbidden:** hardcoded role checks (`roles.includes("admin")`) outside `modules/core/domain/rbac.ts`.
- **XSS & Uploads:** Never render raw HTML (`{@html}`) without explicit server/DOM sanitization. For file uploads, enforce size caps, verify real MIME via *magic bytes*, rename to UUIDs, and store outside webroot.
- **Anti-Mass Assignment & Server-Only Business Logic:** Validate every request body/form/query with Zod 4 `z.strictObject()` (or `.strict()` / `parseStrictObject()`) to reject undeclared fields. Keep all pricing, discounts, subscription/quota checks, and paywall enforcement strictly on the server (never inside `client.ts` or `.svelte`).
- **Endpoint AuthZ, Sessions & Environments:** Every mutating/private endpoint and Go HTTP handler must invoke `requirePermission`/`guarded` (or explicit `// @public-route: <reason>`). Enforce `"development" | "staging" | "test" | "production"` segregation with zero remote prod DB connections in dev/test and zero TLS/superuser bypass flags. Never store tokens in `localStorage`/`sessionStorage`.

### 3.3. Typed Error Taxonomy, Wrappers & Testability
- **Error Hierarchy (`shared/errors/app-error.ts`):** `ValidationError` (400), `UnauthorizedError` (401), `ForbiddenError` (403), `NotFoundError` (404), `ConflictError`/`DomainError` (409/422), `InfrastructureError` (500/503). Map PostgreSQL SQLSTATE codes and constraint names centrally in `shared/errors/pg-error.ts`.
- **Mandatory Wrappers:** Wrap service mutations in `guarded()` (audits into `schema_core.audit_logs` within the same transaction), Form Actions in `runAction()`, and API endpoints in `runApiHandler()`.
- **Repository DI:** Every `application/*-service.ts` accepts an optional `repo` dependency so use cases are unit-testable with in-memory fakes without PostgreSQL.
- **Soft & Hard File Ceilings:** Warn at `> 500 LOC` services (`> 250 LOC` compact `service.ts`) and `> 400 LOC` `.svelte`; **block CI** at `> 650 LOC` services, `> 500 LOC` `.svelte`, or `> 300 LOC` files in `shared/` (use `.harness/debt-budget.json` ratchet for brownfield legacy).
- **Versioned Events & Expiring Feature Flags:** Every event contract in `shared/events/` MUST include a literal `version` field (e.g. `version: 1`) for additive evolution. Every feature flag MUST be registered in `shared/flags/registry.json` with `owner` and `sunset_date` (`YYYY-MM-DD`); expired flags fail `dev-harness check`.

### 3.4. Caching, HTTP Headers & Lightweight CQRS (Opt-In Under Metrics)
- **HTTP `Cache-Control` & `Vary`:** Set `Cache-Control: private, no-store` on all authenticated/PII routes; `public, max-age=31536000, immutable` on hashed assets; weak `ETag` + `Vary: Accept-Language, Accept-Encoding` on public catalogs.
- **Lightweight Internal CQRS (Level 2 Default):** Separate `application/commands/` (transactional, uncached) from `application/queries/` (batch `getByIds`, approved read-only SQL views, optional `CachePort`). Never extract a dedicated external Read API unless measured production SLOs breach (`read:write > 20:1` and `p99 > 300ms` after PostgreSQL + Valkey tuning).
- **`CachePort` Contract (Valkey `BSD-3-Clause` / Memcached — opt-in on SLO need):**
  - Multi-tenant key namespace: `v{ver}:t:{tenantId}:m:{module}:{entity}:{idOrHash}` (`t:global` for shared catalogs).
  - Always set explicit TTL with `±10%–15%` jitter, *single-flight* anti-stampede, event-driven invalidation via `shared/events/`, `allkeys-lru` eviction, and *fail-open* degradation to PostgreSQL. Never call `KEYS *` / `.keys("*")`.
- **AI Exact Caching (Level 3 / AI):** Cache deterministic prompts and embeddings in `modules/ai/` by SHA-256 content hash (`Bun.CryptoHasher` / `crypto/sha256`).
- **Runtime Resilience & Graceful Shutdown:** Every external HTTP/LLM call MUST pass an `AbortSignal` timeout (`no-fetch-without-signal`, `severity: error`), cap LLM output tokens (`maxTokens`/`maxOutputTokens`), close `WebSocket` connections cleanly, use bounded exponential backoff + jitter (`shared/http/resilience.ts`), isolate failing upstreams with a `CircuitBreaker`, enforce webhook/event idempotency keys, and drain HTTP/DB connections cleanly on `SIGTERM`/`SIGINT` (`shared/http/shutdown.ts`).

---

## 4. PostgreSQL Data Isolation & Schema Hygiene (Level 2 & Level 3)

1. **Exclusive ownership & single convention:** One language across all schemas; exclusive `pgSchema("schema_<domain>")`; zero cross-module `JOIN`s or `FOREIGN KEY`s (reference foreign entities as scalar IDs).
2. **Zero-Downtime Migrations only (zero `db:push`):** Every table, index, SQL view, and `EXCLUDE` constraint MUST live in `shared/database/migrations/` (or `internal/shared/database/migrations/` in L3 Go) via `db:generate` + `db:migrate`. Use *expand-and-contract* for breaking schema changes with a verified rollback (`down`) plan; never emit `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, `RENAME COLUMN/TABLE`, `ALTER COLUMN ... TYPE`, `ADD COLUMN ... NOT NULL` without `DEFAULT`, or non-`CONCURRENTLY` indexes **on pre-existing tables** without explicit human `[ESCALATION_REQUIRED]` approval (standard `CREATE INDEX` is permitted when `CREATE TABLE` occurs in the same migration file; indexes on live tables require non-transactional `CREATE INDEX CONCURRENTLY`). Register every new DB constraint message in `shared/errors/pg-error.ts` (unwrapping `error.cause` for Drizzle 0.45+).
3. **Mandatory columns, multi-tenancy RLS, indexes & no base64 blobs:** Every transactional table MUST define `created_at`, `updated_at`, explicit soft-delete lifecycle (`deleted_at` or `is_active` + partial unique index), and a **B-Tree index on every internal `FOREIGN KEY`**. Never store files/images as base64 inside relational tables (use object storage). Multi-tenant tables (`multitenancy: true` or declaring `tenant_id`) MUST enforce PostgreSQL RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY` + `CREATE POLICY`, never skipped by repository predicates alone). Use `jsonb` (never `text`) for JSON and `bigint` for append-only tables (`audit_logs`, logs).
4. **Immutable Audit Trail, Partitioning & Advanced Privacy (DSAR / Field Encryption):** Record all critical mutations in the single monthly range-partitioned `schema_core.audit_logs` table protected by a `BEFORE UPDATE OR DELETE` append-only trigger (never create parallel per-module audit tables). Redact secrets and sensitive PII before writing `audit_logs.metadata` (`jsonb`), enforce retention/TTL partition drop schedules per module, support DSAR subject export/erasure (`subject_id`) where personal data is stored, and version field-level encryption envelopes (`key_version`) for sensitive columns.
5. **Local transactions & pool safety:** Scope `db.transaction` to a single module. Never fire more concurrent DB queries in one request than `Math.floor(pool.max / 2)`.
6. **Dedicated read-only SQL Views:** Allowed only when in-memory batch composition hits measured latency/pagination limits; must be read-only, formally migrated, and approved in `./docs/STACK_ADJUSTMENT.md`.
7. **Backup, PITR, `search_path` & Role Isolation:** Follow `./.harness/contracts/DATABASE_BACKUP.md` (adapts to `database_engine` in `AGENT_STATE.md`). Fix `SET search_path = ''` on all PostgreSQL functions/triggers, separate `app_rw` / `app_migrator` / `app_backup` roles (`pg_read_all_data` + audited `BYPASSRLS` so RLS never yields empty dumps), and coordinate historical restores with DSAR erasure records.

---

## 5. Escalation Format (Architecture Tension)

If a requirement forces breaking any rule above, HALT and emit:

```text
[ESCALATION_REQUIRED]
- Type: MODULAR_ARCHITECTURE_TENSION
- Rule: <ARCHITECTURE.md Section>
- Detail: <involved modules and technical justification>
- Options: A) Keep isolation via batch facades/workflow | B) Approve read-only SQL view in docs/STACK_ADJUSTMENT.md | C) Redefine domain boundaries in docs/PRD.md
[/ESCALATION_REQUIRED]
```
