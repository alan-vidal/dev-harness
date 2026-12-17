---
name: modular-monolith-architecture-ssot
version: 2.0.0
role: Immutable contract for 11-layer topology, modular monolith boundaries, split barrels, IAM, errors, async events, AI isolation, and data isolation
immutable_contract: true
authority: "Immutable — Read-only for all agents and skills"
orchestrator: ./.harness/AGENT.md
related_contracts:
  engineering: ./.harness/contracts/STACK.md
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
| 1 | **Presentation (UI)** | `src/routes/**/*.svelte`, `src/lib/components/**`, `modules/<d>/ui/**` | `frontend/src/**` | Rendering, local UI state, A11y, i18n formatting. | SQL, direct DB/SDK calls, domain invariants, env secrets. |
| 2 | **Edge / Transport Middleware** | `src/hooks.server.ts`, `shared/http/middleware/` | `internal/transport/middleware/` | Rate-limit, CORS, security headers, `requestId`, session extraction. | Business rules, SQL queries, HTML rendering. |
| 3 | **Application / Controllers** | `src/routes/**/+server.ts`, `+page.server.ts` (thin adapters); `src/server/workflows/` (cross-module); `modules/<d>/application/` | `internal/transport/http/`, `internal/workflows/`, `internal/modules/<d>/application/` | Zod input parsing, IAM check via `ActorContext`, use-case orchestration, error-to-HTTP mapping. | Raw SQL, UI markup, importing foreign `infrastructure/`. |
| 4 | **Domain (Business Core)** | `modules/<d>/domain/` | `internal/modules/<d>/domain/` | Pure entities, Value Objects, state machines, invariants, domain errors. | Imports from `infrastructure/`, `src/`, Svelte, HTTP, Drizzle/`pgx`, or `process.env`. |
| 5 | **Integration & Async Events** | `shared/events/` (typed bus/outbox); `modules/<d>/infrastructure/adapters/`; `src/routes/api/webhooks/` | `internal/shared/events/`, `internal/workers/`, `internal/modules/<d>/infrastructure/adapters/` | External APIs (payments, email), webhooks (signature check -> command/event), async jobs, idempotency. | Blocking HTTP with slow I/O; raw SQL inside webhook routes. |
| 6 | **Persistence (Data Access)** | `modules/<d>/infrastructure/{schema,repository}.ts`; `shared/database/{client,views}/` | `internal/modules/<d>/infrastructure/sqlc/` | Parameterized SQL, Drizzle/`sqlc` repos, local transactions, approved read-only views. | Cross-module `JOIN`s, cross-module `FOREIGN KEY`s, workflow orchestration. |
| 7 | **Security & IAM** | `shared/auth/context.ts` (types/guards only); `modules/auth/` (identity persistence) | `internal/shared/auth/`, `internal/modules/auth/` | `ActorContext` contract, RBAC evaluation, session/token verification. | Passing raw HTTP `Request`/`Cookies` into `application/` or `domain/`. |
| 8 | **Observability & Errors** | `shared/errors/`, `shared/observability/` | `internal/shared/errors/`, `internal/shared/observability/` | Typed error taxonomy, structured JSON logger with `requestId`, `/healthz`. | Empty `catch {}`; leaking stack traces to clients. |
| 9 | **Cache & Performance** | `shared/cache/` (optional `CachePort`); batch facade queries (`getByIds`) | `internal/shared/cache/` | Explicit TTL cache, HTTP `Cache-Control`, N+1-free batch reads. | Implicit mutable globals; cross-module cache key collisions. |
| 10 | **Intelligence / AI** | `modules/ai/` (or `shared/ai/` port + versioned `prompts/`) | `internal/modules/ai/` | LLM adapter, prompt templates, Zod output validation, timeouts, fallback, token/cost logs. | Calling LLM SDKs from `domain/` or `src/routes/`; unvalidated LLM output mutating DB. |
| 11 | **Infrastructure & DevOps** | `shared/config/env.ts` (Zod env boot check), `Dockerfile`, `docker-compose.yml`, `.github/workflows/` | Same + `cmd/api/main.go` | Startup env validation, containers, CI/CD, migrations, `semantic-release`. | Reading `process.env` outside `shared/config/env.ts`. |

---

## 2. Internal Module Anatomy & Strict Dependency Direction

```text
modules/<domain>/
├── index.ts                 # [PUBLIC — SERVER ONLY] Commands, Queries, Batch Queries, DTOs/Zod
├── contracts/schemas.ts     # [PUBLIC] Plain DTOs, Event payloads, and Zod schemas
├── domain/model.ts          # [PRIVATE] Pure entities, Value Objects, invariants
├── application/             # [PRIVATE] Module use cases (accepts ActorContext)
├── infrastructure/          # [PRIVATE] schema.ts, repository.ts, external adapters
├── ui/                      # [OPTIONAL — CLIENT SAFE] Domain Svelte components
│   └── index.ts             # [PUBLIC — CLIENT ONLY] Re-exports UI components & client types
└── tests/                   # [PRIVATE] Unit and integration tests (bun test)
```

*(In Level 3 Go, `modules/<domain>/` maps to `internal/modules/<domain>/` with exported package functions at the module root.)*

### Macro & Micro Dependency Rules (Verified by `dev-harness check --arch`)
1. **Macro:** `Presentation -> Edge/Controllers -> Modules (Server Facade) -> Shared`
2. **Micro (inside `modules/<domain>/`):**
   - `domain/` imports ONLY `shared/errors` and pure stdlib.
   - `application/` imports `domain/`, `contracts/`, `shared/auth/context`, `shared/events`, and repository/adapter interfaces (never concrete foreign schemas).
   - `infrastructure/` implements repository/adapter interfaces using `domain/` and `shared/database`.
   - `ui/` imports ONLY `contracts/` (types/Zod) and `src/lib/components/`. **Never** imports `application/`, `infrastructure/`, or `modules/<domain>/index.ts`.
3. **Split Barrel Rule (Zero Deep Imports):**
   - Server code imports ONLY from `modules/<domain>/index.ts`.
   - Client UI imports ONLY from `modules/<domain>/ui/index.ts` or `modules/<domain>/contracts/schemas.ts`.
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

### 3.2. Cross-Cutting IAM (`ActorContext`)
- `src/hooks.server.ts` (or Go auth middleware) authenticates the request via `modules/auth/index.ts` and attaches an immutable `ActorContext` (`{ actorId, roles, tenantId, requestId }`) from `shared/auth/context.ts`.
- Controllers pass `ActorContext` explicitly into `application/` use cases. Authorization (RBAC/ownership) is enforced inside `application/`, never only in UI.

### 3.3. Typed Error Taxonomy (`shared/errors/`)
Every module throws or returns typed errors from 5 base classes: `ValidationError` (400), `AuthError` (401/403), `NotFoundError` (404), `DomainError` (409/422), and `InfrastructureError` (500/503). Controllers map them deterministically to HTTP status codes and i18n keys without leaking internal details.

---

## 4. PostgreSQL Data Isolation

1. **Exclusive table ownership:** Prefix every table with `<domain>_<entity>` (or dedicated PostgreSQL schema `<domain>.<entity>`).
2. **Zero cross-module `JOIN`s and `FOREIGN KEY`s:** Reference foreign entities strictly as scalar IDs (`customerId: string`).
3. **Local transactions:** Scope `db.transaction` strictly to tables owned by a single module.
4. **Dedicated read-only SQL Views:** Allowed only when in-memory composition hits measured latency/pagination limits; must be read-only, migrated under `shared/database/views/`, and approved in `./docs/STACK_ADJUSTMENT.md`.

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
