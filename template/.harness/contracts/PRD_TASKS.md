---
name: product-module-tasks-template
version: 1.0.0
role: Mandatory layer-ordered tactical task breakdown template (docs/specs/<module>.tasks.md)
orchestrator: ./.harness/AGENT.md
parent_contract: ./.harness/contracts/PRD_MODULO.md
output_artifact: ./docs/specs/[module-slug].tasks.md
---

# Tactical Tasks: `[module-slug]`

Copy to `./docs/specs/[module-slug].tasks.md` at the start of Phase 4 before editing code. Complete tasks strictly in layer order and set `status: "converged"` only when every checkbox and acceptance criterion is verified.

```yaml
module: "[module-slug]"
spec: "./docs/specs/[module-slug].md"
status: "in_progress" # in_progress | converged
```

## 1. Persistence & Migrations
- [ ] `T-01`: Define tables + B-Tree FK indexes + standard timestamps in `modules/<m>/infrastructure/schema.ts`.
- [ ] `T-02`: Generate & apply migration on `db-test` (`db:generate` + `db:migrate`); register new constraints in `shared/errors/pg-error.ts`.

## 2. Contracts & Pure Domain
- [ ] `T-03`: Define Zod schemas (`.trim()` before format checks) and DTOs in `modules/<m>/contracts/schemas.ts`.
- [ ] `T-04`: Implement pure domain rules in `modules/<m>/domain/` + deterministic unit tests (`>= 90%`).

## 3. Application & Split Barrels
- [ ] `T-05`: Implement repository + `application/*-service.ts` (optional repo DI, `requirePermission`, `guarded()`, `audit_logs`).
- [ ] `T-06`: Expose server facade (`index.ts`) and client-safe facade (`client.ts`) + DB-free unit tests with fake repo.

## 4. Delivery (HTTP / UI) & Integration
- [ ] `T-07`: Implement thin `+page.server.ts` (`runAction`) / `+server.ts` (`runApiHandler`) and `.svelte` views (`<= 400 LOC`, `$modules/<m>/client`).
- [ ] `T-08`: Add DB constraint integration test in `modules/<m>/tests/integration/` (`db-test`).

## 5. Convergence Check
- [ ] `T-09`: Inner Loop green + 100% of `./docs/specs/[module-slug].md` *Given/When/Then* criteria covered -> set `status: "converged"`.
