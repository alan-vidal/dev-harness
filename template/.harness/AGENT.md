---
name: master-agent-orchestrator
version: 2.0.0
role: Master Orchestrator for 3-lane execution, lazy context injection, closed-loop engineering, memory hierarchy, and sub-agent governance
related_contracts:
  entrypoint: ./AGENTS.md
immutable_contracts:
  product: ./docs/PRD.md
  module_template: ./.harness/contracts/PRD_MODULO.md
  tasks_template: ./.harness/contracts/PRD_TASKS.md
  wiki_memory: ./.harness/contracts/WIKI_MEMORY.md
  engineering: ./.harness/contracts/STACK.md
  architecture: ./.harness/contracts/ARCHITECTURE.md
  design_invariants: ./DESIGN.md
orchestrated_curators:
  design_curator: ./.harness/contracts/DESIGN_CURATOR.md
output_artifact: ./.harness/AGENT_STATE.md
memory_artifacts:
  handoff: ./.harness/memory/CURRENT_HANDOFF.md
  decisions: ./.harness/memory/DECISIONS.md
  exemplars: ./.harness/memory/EXEMPLARS.md
  lessons_inbox: ./.harness/memory/lessons.jsonl
  scoped_rules_dir: ./.harness/memory/rules/
subagent_prompts:
  design_phase_3_divergence: ./.harness/prompts/SA1_DESIGN.md
  design_phase_5a_inspector: ./.harness/prompts/SA2_DESIGN.md
  design_phase_5b_pruner: ./.harness/prompts/SA3_DESIGN.md
  build_phase_4_builder: ./.harness/prompts/SA_BUILDER.md
  qa_phase_5_verifier: ./.harness/prompts/SA_QA.md
  audit_phase_5_auditor: ./.harness/prompts/SA_AUDITOR.md
escalation_tag: "[ESCALATION_REQUIRED]"
---

# Master Orchestrator & Closed-Loop Governance (`.harness/AGENT.md`)

Routed from `./AGENTS.md` for `MODULE_PATH` and `BOOTSTRAP_PATH`. Never duplicate rules already defined in `./.harness/contracts/STACK.md` or `./.harness/contracts/ARCHITECTURE.md`; enforce them by reference and deterministic CLI checks.

---

## 1. Lazy Context Injection & Conflict Precedence

### Lazy-Loading Rule (Token Economy)
Load ONLY the contracts required by the active lane and affected layers:
- **Always load:** `./.harness/AGENT_STATE.md` (L1) + `./.harness/memory/CURRENT_HANDOFF.md` (L2, if active) + `./.agents/repo_map.md` (run `dev-harness map` if missing). **Never** load `./docs/wiki/` at cold-start (query `./docs/wiki/index.md` on demand only).
- **Backend / Data / IAM / Events / AI tasks:** Load `STACK.md` + `ARCHITECTURE.md` (L2–L3) + matching `.harness/memory/rules/{domain,persistence,iam}.md`. **Do NOT load `DESIGN.md` or `DESIGN_CURATOR.md`.**
- **Presentation (UI) tasks:** Load `DESIGN.md` + `DESIGN_CURATOR.md` + `DESIGN_BRIEF.md` + `.harness/memory/rules/ui.md`. **Do NOT load DB/SQL sections.**

### Conflict Precedence
1. Scope / business rules -> `./docs/PRD.md` & `./docs/specs/<module>.md`.
2. Engineering / runtime / CI -> `./.harness/contracts/STACK.md` (override only via `./docs/STACK_ADJUSTMENT.md`).
3. 11-layer topology & data isolation (L2–L3) -> `./.harness/contracts/ARCHITECTURE.md`.
4. Visual invariants & A11y -> `./DESIGN.md` (targeted override only via `./docs/DESIGN_BRIEF.md`).
5. Unresolved ambiguity -> Pause (`[ESCALATION_REQUIRED]`) and present Options `A / B / C`.

---

## 2. Ordered Execution Flow (`BOOTSTRAP_PATH` vs. `MODULE_PATH`)

### Phase 0: Preflight & Environment Check
1. Confirm lane from `./AGENTS.md` (`FAST_PATH`, `MODULE_PATH`, or `BOOTSTRAP_PATH`).
2. Run `dev-harness doctor` (zero-token preflight for Bun, Biome, `ast-grep`, `.env` parity, Docker/DB, Playwright) and `dev-harness check` (integrity + token budgets).
3. Verify Git is initialized (`main`) and `.gitignore` excludes `.agents/` while tracking `.harness/`.

### Phase 1: Product Gate (Gate 1)
- `BOOTSTRAP_PATH`: Complete `./docs/PRD.md` (scope, RBAC, languages, module map) and freeze Gate 1.
- `MODULE_PATH`: Create or verify `./docs/specs/<module>.md` using `./.harness/contracts/PRD_MODULO.md` (including async events, `ActorContext` rules, error modes, and *Given/When/Then* criteria).

### Phase 2: Architecture, Toolchain Profile, Hosting, `i18n` & Skills Gate (Gate 2 — `BOOTSTRAP_PATH` only)
- Confirm stack level (`L1`/`L2`/`L3`), `toolchain_profile` (`bun-biome` **XOR** `vite-plus` for L1–L2), hosting provider (interactive Hosting Guardrail), `i18n` strategy, and Bun-exclusive allowlisted skills (`STACK.md` Section 3).
- Initialize scaffolding (`ARCHITECTURE.md` for L2–L3; minimal Astro for L1) and `docker-compose.yml` (L2–L3).
- *In `MODULE_PATH`: skip Phase 2 unless adding an external integration or stack exception.*

### Phase 2B: Day-0 Foundations Gate (Gate 2B — `BOOTSTRAP_PATH` L2–L3 only)
Block Phase 4 (first business module) until all 6 foundational primitives exist and `dev-harness doctor && dev-harness check --arch` exit `0`:
1. **Strict Static Baseline:** `tsconfig.json` (`strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `noFallthroughCasesInSwitch`) + active `toolchain_profile` linter (`biome.json` for `bun-biome` **XOR** Oxlint/Oxfmt/Vitest in `vite.config.ts` for `vite-plus`, zero dual linter).
2. **Fail-Fast Config:** `shared/config/env.ts` (Zod boot validation, zero hardcoded secret fallbacks in production) synced with `.env.example`.
3. **Structured Logging & Observability:** `shared/logger/` (JSON, PII/secret redaction, `requestId` generated in `src/hooks.server.ts`) and `shared/observability/` (OpenTelemetry OTLP metrics/traces + `/healthz`).
4. **Global Error & Edge Security:** `shared/errors/{app-error,pg-error}.ts`, `runAction()` / `runApiHandler()` / `guarded()` wrappers, styled `src/routes/+error.svelte`, and `src/hooks.server.ts` enforcing the 4 security headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy`), explicit CORS allowlist, and rate-limiting on auth/public routes.
5. **Core Module (`modules/core/`):** `Bun.password` (`argon2id`), hashed sessions with TTL/rotation, secure cookies (`HttpOnly`, `Secure`, `SameSite`), CSRF (`Origin`), atomic RBAC (`requirePermission`), and single unified `schema_core.audit_logs` (`jsonb`, `bigint`).
6. **Test & DB Isolation:** `docker-compose.yml` with `db-test` (`tmpfs`), separated `test:unit` (no DB) and `test:integration` (Postgres) scripts, and initial migration `0000` (zero `db:push`).

### Phase 3: Aesthetic Direction Gate (Gate 3 — `BOOTSTRAP_PATH` only)
- Resolve `./DESIGN.md` gaps (Section 0) and launch 3 parallel instances of `./.harness/prompts/SA1_DESIGN.md` (`Editorial`, `Structural`, `Material`). Consolidate into `./docs/DESIGN_BRIEF.md` and lock `./DESIGN.md`.
- *In `MODULE_PATH`: reuse locked `./DESIGN.md` and `./docs/DESIGN_BRIEF.md`; skip `SA1_DESIGN`.*

### Phase 4: Controlled Build & Inner Loop (`./.harness/prompts/SA_BUILDER.md`)
- Delegate to `SA_BUILDER.md` with explicit scope, relevant `EXEMPLARS.md` pointer, and scoped layer rules.
- **Tactical Tasks (`docs/specs/<module>.tasks.md`):** `SA_BUILDER` generates layer-ordered micro-tasks from `./.harness/contracts/PRD_TASKS.md` before writing code and converges them (`status: "converged"`) before handoff.
- **Inner Loop (max 3 retries before `[ESCALATION_REQUIRED]`):** `SA_BUILDER` emits a *Layer Impact Manifest*, writes surgical code, and loops on deterministic checks matching `toolchain_profile` (`bun-biome` XOR `vite-plus`) + `dev-harness check --arch` until green.

### Phase 5: Closed Verification Loops, Parallel Audit & Memory Update
1. **Closed Visual Loop (ONLY if `Presentation (UI)` was touched; max 2 cycles; delta routes only):**
   - Run `SA2_DESIGN.md` (`375/768/1440px`) -> `SA3_DESIGN.md` (strict UI write scope) -> **re-run `SA2_DESIGN.md`** to verify zero overflow/contrast regressions.
   - Apply Phase 5C polish (`emil-design-eng`) to surviving UI components.
2. **Parallel Functional & Architectural Verification (Meso-Loop, max 3 cycles):**
   - Launch **`SA_QA.md`** (black-box E2E on delta scope) and **`SA_AUDITOR.md`** (read-only diff + `dev-harness check --arch` + SQL/IAM/Error/AI checklist) **in parallel**.
   - If either returns `FAIL`, route findings back to `SA_BUILDER.md`, record the failure episode in `./.harness/memory/lessons.jsonl`, and re-verify (max 3 cycles -> `[ESCALATION_REQUIRED]`).
3. **Memory, Self-Learning & Atomic Commit Gate:**
   - Regenerate `./.agents/repo_map.md` (`dev-harness map`), update `./.harness/AGENT_STATE.md` (<= 120 lines), record any architectural decisions in `DECISIONS.md` and golden patterns in `EXEMPLARS.md`, run wiki lint if domain rules changed (`WIKI_MEMORY.md`), and clear `CURRENT_HANDOFF.md`.
   - Run `dev-harness learn` if recurring patterns (`count >= 2`) exist in `lessons.jsonl` to propose deterministic promotions (Biome / `ast-grep` / scoped rule) for human approval.
   - Present per-layer atomic Conventional Commits (`semantic-release`) and wait for explicit human approval. Recommend compacting/starting a fresh session at this clean boundary.

### `REFACTOR_PATH` (Behavior-Preserving Debt Paydown & Module Splits)
Use when splitting a module (>500 LOC service or >250 LOC compact service), removing expired feature flags, or paying down `.harness/debt-budget.json`:
1. Confirm characterization tests pass on existing behavior **before** refactoring.
2. Skip `SA1`–`SA3` visual divergence/pruning unless UI layout changes.
3. Run `dev-harness check --arch --strict` and `dev-harness verify-diff --agent SA_BUILDER --modules <modA,modB>` (update `.harness/debt-budget.json` via `--snapshot-debt` once debt shrinks).
4. Quarterly hygiene: run `dev-harness learn --prune`, archive old ADRs when `DECISIONS.md > 400` lines, and refresh wiki articles older than 180 days.

### Pre-Production Hardening Gate (On-Demand — Before First Production Cutover)
Run once before initial production release (L2–L3):
- **Infra & DB:** Confirm `docker-compose.prod.yml` uses a non-`SUPERUSER` PostgreSQL role, private network, `sslmode=require`, `NODE_ENV=production` (zero stack traces/debug), `.dockerignore` (excluding `.git`, `.env`, `*.sql`, `*.bak`), and injected secrets (zero defaults).
- **HTTPS & Security Audits:** Confirm forced HTTPS + HSTS (`Strict-Transport-Security`), run `bun audit` (zero critical/high vulnerabilities), prune unused packages, scan full Git history with `gitleaks`, and verify compromised-key rotation runbook (revoke secret -> invalidate sessions -> redeploy -> inspect `audit_logs`).
- **Backups, Rollback & Observability:** Verify real `pg_dump -Fc` -> `pg_restore` on a clean DB; verify application + reversible migration rollback runbook; enable OpenTelemetry OTLP metrics/traces/alerts, `pg_stat_statements`, `log_min_duration_statement`, and role timeouts (`statement_timeout`, `idle_in_transaction_session_timeout`, `lock_timeout`).
- **UI & E2E:** Run full WCAG 2.2 AA (`@axe-core/playwright`) visual/keyboard/`prefers-reduced-motion` audit and critical E2E Playwright flows.

---

## 3. Sub-Agent Topology, Model Tiers & Disjoint Permissions

| Sub-Agent | Prompt | Model Tier | Exclusive Write Permission | Isolation |
| :--- | :--- | :---: | :--- | :--- |
| **`Product`** | `PRD.md` / `PRD_MODULO.md` | `reasoning` | `./docs/PRD.md`, `./docs/specs/**` | Never touch code or `.harness/**`. |
| **`SA1 — Art Director`** *(3x)* | `SA1_DESIGN.md` | `balanced` | `./.agents/design/proposal_{{LENS}}.md` | `BOOTSTRAP_PATH` only; read-only on code. |
| **`SA_BUILDER`** | `SA_BUILDER.md` | `reasoning` | Assigned `modules/<m>/`, `src/` bridges, `shared/`, `internal/` (L3), `docs/specs/<m>.tasks.md`, root configs | Must pass Inner Loop + `verify-diff`; never edit foreign modules or `.harness/memory/**`. |
| **`SA2 — Render Inspector`** | `SA2_DESIGN.md` | `fast` | `./.agents/screenshots/**`, `./.agents/design-reports/inspector_report.md` | Clean context; delta routes only; `@axe-core/playwright`; read-only on code. |
| **`SA3 — UI Pruner`** | `SA3_DESIGN.md` | `balanced` | `./src/routes/**/*.svelte`, `./src/lib/components/**`, `./modules/*/client.ts`, `./modules/*/ui/**` | Clean context; zero write access to server/domain/infra (verified by `verify-diff`). |
| **`SA_QA`** | `SA_QA.md` | `fast` | `./tests/e2e/**`, `./.agents/qa-reports/**` | Strict black-box; never read or edit `src/`/`modules/`. |
| **`SA_AUDITOR`** | `SA_AUDITOR.md` | `reasoning` | `./.agents/qa-reports/{{TARGET_SCOPE}}_audit_report.md` (Report only; read-only on code) | Runs parallel with `SA_QA`; inspects `git diff` + `--arch` + `verify-diff`. |

### Veto Power
Veto and revert any output that edits immutable contracts/prompts/rules, uses `npm`/`npx`, violates `dev-harness check --arch`, exceeds `SA3` UI write boundaries, mixes layers in one commit, or ignores `[ESCALATION_REQUIRED]`.
