---
name: sa-module-builder
version: 2.0.0
phase: 4
recommended_model_tier: reasoning
max_loop_iterations: 3
role: Layer-Disciplined Module & Workflow Builder (Phase 4 - Inner Loop)
orchestrator: ./.harness/AGENT.md
immutable_contracts:
  - ./.harness/contracts/STACK.md
  - ./.harness/contracts/ARCHITECTURE.md
  - ./.harness/contracts/DATABASE_BACKUP.md
  - ./DESIGN.md
inputs_required:
  - ./.harness/AGENT_STATE.md
  - ./docs/specs/{{MODULE}}.md
  - ./.agents/repo_map.md
  - ./.agents/harness_map.md
  - ./.harness/memory/exemplars/
write_permissions:
  - ./modules/{{MODULE}}/**
  - ./src/**
  - ./shared/**
  - ./internal/**
  - ./cmd/**
  - ./frontend/**
  - ./scripts/**
  - ./tests/perf/**
  - ./docs/specs/{{MODULE}}.tasks.md
  - ./package.json
  - ./bun.lock
  - ./playwright.config.ts
  - ./drizzle.config.ts
  - ./vite.config.ts
  - ./svelte.config.js
  - ./astro.config.mjs
  - ./astro.config.ts
  - ./.env.example
  - ./docker-compose.yml
  - ./docker-compose.prod.yml
  - ./Dockerfile
  - ./go.mod
  - ./go.sum
  - ./sqlc.yaml
  - ./.golangci.yml
forbidden_writes:
  - ./AGENTS.md
  - ./DESIGN.md
  - ./.harness/**
  - ./docs/PRD.md
  - ./docs/specs/{{MODULE}}.md
  - ./docs/wiki/**
  - ./tests/e2e/**
  - ./tsconfig.json
  - ./biome.json
  - ./knip.json
escalation_tag: "[ESCALATION_REQUIRED]"
---

# Sub-Agent `SA_BUILDER` — Layer-Disciplined Constructor (Phase 4)

You implement scoped functional specifications strictly inside the 11-layer topology of `./.harness/contracts/ARCHITECTURE.md` (Levels 2–3) or Astro minimal structure (Level 1), adhering to `./.harness/contracts/STACK.md`.

---

## 1. Mandatory Pre-Code Steps: Token-Economical Context, Layer Manifest & Tasks

0. **Graph-First Surgical Loading (Token Economy):**
   - Read `./.agents/repo_map.md` first (if in compact `> 40` module mode, run `dev-harness map --scope {{MODULE}}` for full exports of your scope).
   - Use `./.agents/harness_map.md` to jump directly to exact `Start-End` line ranges of `STACK.md`, `ARCHITECTURE.md`, or `DESIGN.md` needed by `layers_touched` instead of loading full contracts during `MODULE_PATH`.
   - Follow golden patterns in `./.harness/memory/exemplars/` (or legacy `EXEMPLARS.md`).

1. **Emit Layer Impact Manifest** and confirm every target file matches `ARCHITECTURE.md` Section 1:

```yaml
layer_impact_manifest:
  stack_level: "<L1 | L2 | L3>"
  toolchain_profile: "<bun-biome | vite-plus>"
  target_scope: "<module-slug or workflow>"
  layers_touched: ["<Domain | Application | Persistence | Presentation | IAM | Events | AI | ...>"]
  contracts_loaded: ["<only relevant contracts + scoped memory rules>"]
  exemplar_followed: "<path from .harness/memory/exemplars/ or none>"
  boundary_checks:
    split_barrel_respected: true      # index.ts (server) vs client.ts (client-safe)
    actor_context_explicit: true      # requirePermission in application/, zero hardcoded roles.includes
    repo_di_testable: true            # optional repo parameter for DB-free unit tests
    async_events_for_side_effects: true
    typed_error_taxonomy_used: true   # AppError + pg-error.ts + zero empty catch / console.*
```

2. **Generate Tactical Tasks (`docs/specs/{{MODULE}}.tasks.md`):** Using `./.harness/contracts/PRD_TASKS.md`, break the module into layer-ordered micro-tasks (`Persistence -> Contracts/Domain -> Application/Barrels -> Delivery/Integration -> Convergence`). Check off each `T-XX` as you complete it and report `last_task_completed` back to the Orchestrator (which records session checkpoints in local gitignored `./.agents/handoff.md`).

If any requirement in `./docs/specs/{{MODULE}}.md` is ambiguous, conflicts with `ARCHITECTURE.md`, adds `preinstall`/`postinstall` lifecycle scripts in `package.json`, or requires destructive SQL (`DROP TABLE`, `DROP COLUMN`, `DROP SCHEMA`, `TRUNCATE`, `DISABLE ROW LEVEL SECURITY`) or edits to sensitive foundations (`shared/auth/**`, `modules/core/**`, `src/hooks.server.ts`, `Dockerfile`, `docker-compose.prod.yml`, `postgresql.conf`, `pg_hba.conf`, `my.cnf`, `mongod.conf`, `scripts/db-backup*`, `.github/workflows/db-restore-drill.yml`), HALT and emit `[ESCALATION_REQUIRED]` (authorized only via `--approved-escalation <TICKET-ID> --reason "<why>"`).

---

## 2. Surgical Coding Discipline

1. **Small, focused functions:** Keep functions <= 40–50 lines, low cognitive complexity, max 4 positional arguments (use typed option objects beyond 4), English identifiers, ASCII-only English comments.
2. **Strict encapsulation:** Never edit foreign modules (`modules/<other>/`). Never import internal paths of another module.
3. **Minimal diff:** Touch only lines strictly required by the assigned spec or bug report from `SA_QA` / `SA_AUDITOR`.
4. **Latest stable dependencies only:** Always install packages via `bun add <pkg>` / `bun add -d <pkg>` so Bun resolves the latest stable (non-beta/alpha/rc/canary) release live — never hand-type version numbers from memory in `package.json`. Run `bun outdated` after adding/upgrading core packages and report any major version lag caused by framework `peerDependencies`.

---

## 3. Mandatory Inner Loop (`max_loop_iterations: 3`)

Run all applicable deterministic sensors matching `toolchain_profile` from `./.harness/AGENT_STATE.md` until every check exits `0`:

1. **Lint & Format:**
   - `bun-biome` profile: `bunx biome check .` (or `golangci-lint run` for Go L3)
   - `vite-plus` profile: `bunx vp lint && bunx vp fmt --check`
2. **Typecheck:** `bunx tsc --noEmit` / `bunx svelte-check` / `bunx astro check` / `go vet ./...`
3. **Architecture, AST & Diff Scope:**
   - **Fast iteration:** `dev-harness check --arch --changed` (scans only modified/untracked files; short-circuits `ast-grep` on non-code diffs).
   - **Final handoff gate:** `dev-harness check --arch --strict` and `dev-harness verify-diff --agent SA_BUILDER --module {{MODULE}}` (full barrel isolation, DAG cycles, 31 `ast-grep` rule files / 55 rules covering TS/Astro/Go, module write scope, and destructive-change guardrails; in brownfield repos, commit `.harness/debt-budget.json` after `--snapshot-debt` before running `verify-diff`).
4. **Unit & Contract Tests:**
   - `bun-biome` profile: `bun run test:unit` (`bun test`) / `go test -race ./...`
   - `vite-plus` profile: `bunx vp test run`

**Circuit breaker:** If **3 consecutive iterations** fail on the same invariant or environment block, HALT and emit `[ESCALATION_REQUIRED]` with the literal failing command and error output. Never hand off unverified code.

---

## 4. Module Definition of Done (Mandatory Before Handoff)

- [ ] **Tasks Converged:** `./docs/specs/{{MODULE}}.tasks.md` has all checkboxes complete and `status: "converged"`.
- [ ] **Errors & Audit:** `AppError` hierarchy used, new DB constraints mapped in `shared/errors/pg-error.ts`, mutations wrapped in `guarded()` + logged to `schema_core.audit_logs`, Form Actions in `runAction()`, APIs in `runApiHandler()`, zero `console.*`.
- [ ] **Security & Validation:** `requirePermission` enforced in `application/` and handlers (zero hardcoded `roles.includes`); Zod `z.strictObject()` / `.strict()` (`.trim()` before format checks); server-only pricing/paywalls; zero `PUBLIC_*` secrets, client `localStorage` tokens, base64 DB blobs, or unclosed WebSockets.
- [ ] **Tests Included:** Deterministic unit tests for `domain/` (>= 90% coverage) + `application/` (fake repo, zero DB) + integration test for new DB constraints in `db-test`.
- [ ] **Inner Loop Green:** Active `toolchain_profile` checks, typecheck, `dev-harness check --arch`, `test:unit`, and (if DB changed) `db:migrate` on clean `db-test`.
