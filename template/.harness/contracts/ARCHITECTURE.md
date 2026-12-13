---
name: modular-monolith-architecture-ssot
version: 1.2.0
role: Immutable contract for modular monolith topology, domain boundaries, data isolation, and dependency rules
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
  - phase_4_module_constructor (Level 2 and Level 3 only)
  - phase_5_architecture_audit (Level 2 and Level 3 only)
runtime_policy: bun-only-no-npm-npx
escalation_tag: "[ESCALATION_REQUIRED]"
---

# Architecture specification: Modular monolith (`.harness/contracts/ARCHITECTURE.md`)

This contract applies **exclusively to Level 2 and Level 3 projects**. Omit this document entirely in **Level 1** (Astro / static sites / landings), where the consolidated mode of `./docs/PRD.md` and the minimal native structure of `./.harness/contracts/STACK.md` apply.

> **Context-loading rule:** In Level 2 and Level 3, read this contract mandatorily in Phase 2 (scaffolding), Phase 4 (`Module Sub-Agent / Builder`), and Phase 5 (`Auditor / Reviewer Sub-Agent`). Never inject it into Level 1 projects or into `SA1_DESIGN`, `SA2_DESIGN`, `SA3_DESIGN`, or `SA_QA` to save tokens.

---

## 1. Root topology and layer separation

Divide every Level 2 or Level 3 project into three zones with strictly disjoint responsibilities:

```text
project/
├── modules/                     # Business core: isolated domains (1 folder = 1 Bounded Context)
│   ├── <domain-a>/
│   └── <domain-b>/
├── src/                         # Delivery layer / Composition Root (SvelteKit in L2 / Frontend in L3)
│   ├── routes/                  # HTTP routes, pages, layouts, and delegated actions
│   └── lib/                     # Cross-cutting UI components without business logic
└── shared/                      # Pure technical primitives (db pool, HTTP client, typed errors, logger, i18n)
```

*(In **Level 3**, the Go backend mirrors this exact separation under `internal/modules/<domain>/`, `cmd/api/` as Composition Root, and `internal/shared/` for technical infrastructure).*

### Dependency direction rule

$$\text{src/ (Routes/UI)} \longrightarrow \text{modules/<domain>/index.ts (Public Facade)} \longrightarrow \text{shared/ (Technical Primitives)}$$

1. **`src/` (Delivery layer):** Acts strictly as a transport and presentation bridge. It receives HTTP requests, validates inputs with **Zod**, calls the public facade of one or more modules at `modules/<domain>/index.ts`, and renders the response. **Never write SQL queries, business rules, or transactions directly in `src/`.**
2. **`modules/<domain>/` (Domains):** Contain all business logic, use cases, persistence, and domain-specific UI components. Never import files from `src/` inside any module.
3. **`shared/` (Technical core):** Contains only business-agnostic technical primitives: PostgreSQL connection pool, base HTTP client, typed error classes, logging utilities, and agnostic `i18n` helpers. **Never place business entities, user models, or shared rules in `shared/`** *(except read-only SQL view migrations authorized in `./docs/STACK_ADJUSTMENT.md` under `shared/database/views/` per Section 4.3)*.

---

## 2. Internal anatomy of a module (`modules/<domain>/`)

Every domain module registered in `./docs/PRD.md` (and specified in `./docs/specs/<domain>.md`) must follow this internal structure:

```text
modules/<domain>/
├── index.ts                 # [PUBLIC] Only exported entry point to the outside
├── contracts/               # [PUBLIC] Plain DTOs and Zod input/output schemas for the domain
│   └── schemas.ts
├── domain/                  # [PRIVATE] Pure entities, Value Objects, rules, and invariants
│   └── model.ts
├── application/             # [PRIVATE] Use cases (Commands and Queries)
│   ├── create-<entity>.ts
│   └── get-<entity>.ts
├── infrastructure/          # [PRIVATE] Drizzle/SQL repositories and external adapters
│   ├── schema.ts            # Table definitions exclusive to this module
│   └── repository.ts
├── ui/                      # [OPTIONAL] Domain-owned Svelte components (re-exported in index.ts)
└── tests/                   # [PRIVATE] Module unit and integration tests (bun test)
```

*(In **Level 3 with Go**, `index.ts` maps to the interfaces and functions exported at the root of package `internal/modules/<domain>/`, while `domain/`, `application/`, and `infrastructure/` keep their internal folders).*

---

## 3. Encapsulation and inter-module communication

### 3.1. Strict barrel rule (zero deep imports)

- `modules/<domain>/index.ts` is the module's **only public boundary**.
- **Allowed:** `import { getUserById, UserSummaryDTO } from "$modules/users";`
- **Prohibited:** `import { usersTable } from "$modules/users/infrastructure/schema";` or importing any internal path (`domain/`, `application/`, `infrastructure/`).
- Expose only **plain DTOs or Zod schemas** from `index.ts` and `contracts/`. Never expose internal ORM instances or mutable entities.

### 3.2. Allowed interaction patterns (aligned with `./.harness/contracts/PRD_MODULO.md` Section 2)

Modules communicate **exclusively through direct synchronous calls to the target module's public facade** (`modules/<domain>/index.ts`):

| Relationship type               | Mandatory mechanism                                                                        | When to use                                                                                |
| :------------------------------ | :----------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| **Synchronous Query (`Query`)** | Call a read function exported from `modules/<other>/index.ts` returning a typed plain DTO. | When a module needs to check existence or read data from another domain before acting.     |
| **Synchronous Command (`Command`)** | Call an action function exported from `modules/<other>/index.ts` with a Zod-validated contract. | When an operation triggers a coordinated mutation or business rule in another module. |

### 3.3. Prohibition of circular dependencies

- Keep the inter-module dependency graph strictly acyclic (**DAG**).
- If Module A imports from B and Module B needs to import from A, **stop implementation**. Lift orchestration of both modules to the delivery layer in `src/`, or extract shared technical primitives to `shared/`.

---

## 4. Data isolation in PostgreSQL and dedicated views

Code modularity breaks down if database tables couple domains underneath:

1. **Exclusive table ownership:** Assign every table to a single module using the domain prefix (`<domain>_<entity>`, e.g., `billing_invoices`) or a dedicated PostgreSQL schema (`billing.invoices`).
2. **Zero `JOIN`s in application code:** Never write SQL queries in application code (`Drizzle`, `sqlc`, `Bun.sql`, or `pgx`) that `JOIN` tables from different modules. For standard reads, invoke the relevant public facades from the composition root (`src/`) or a use case and compose the DTOs in memory.
3. **Dedicated read-only views for performance:** If a read query (e.g., analytical dashboards, consolidated reports, or large paginated listings) hits latency or complexity bottlenecks when composing DTOs in memory, you may create a **dedicated SQL View** (or materialized view) in PostgreSQL. Mandatory rules:
   - Keep the view strictly read-only.
   - Define it through a formal Drizzle/SQL migration inside `shared/database/views/` or an analytics/reporting module.
   - Obtain human approval and record the performance justification explicitly in `./docs/STACK_ADJUSTMENT.md`.
4. **Zero inter-module `FOREIGN KEY`s:** Store cross-module references exclusively as scalar identifiers (`customerId: string` / `UUID`) without `REFERENCES` constraints to another module's tables.
5. **Local transactions:** Scope each database transaction (`db.transaction`) strictly to tables owned by that module.

---

## 5. Architectural audit checklist (Phase 5 — Level 2 and Level 3)

Before approving a delivery in Phase 5 (`Auditor / Reviewer Sub-Agent` and `modern-web-guidance`), verify all items:

- [ ] **Clean `src/` boundary:** Zero SQL queries or domain rules in `src/routes/`.
- [ ] **Barrel respected:** Zero imports into internal subfolders (`domain/`, `application/`, `infrastructure/`) from outside the owning module.
- [ ] **Acyclic graph (DAG):** Zero import cycles across `modules/` folders.
- [ ] **SQL and view isolation:** Zero `JOIN`s in application code and zero inter-module `FOREIGN KEY`s; any dedicated SQL view is read-only, formally migrated, and registered in `./docs/STACK_ADJUSTMENT.md`.
- [ ] **Typed contracts:** All inter-module communication uses explicit Zod-validated DTOs exclusively through typed public facades (`modules/<domain>/index.ts`).

If a functional requirement forces breaking any of these rules (e.g., a large analytical query requiring a dedicated SQL view), pause and emit:

[ESCALATION_REQUIRED]

- Type: MODULAR_ARCHITECTURE_TENSION
- Affected rule: <Section of ARCHITECTURE.md>
- Detail: <involved modules and technical justification>
- Options for the human: A) Keep isolation by composing DTOs in memory from public facades | B) Create a dedicated read-only SQL view authorized in docs/STACK_ADJUSTMENT.md | C) Redefine domain boundaries in docs/PRD.md
  [/ESCALATION_REQUIRED]
