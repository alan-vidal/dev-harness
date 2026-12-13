---
name: master-agent-orchestrator
version: 1.5.0
role: Supreme Orchestrator of SSOT documentation, anti-over-engineering triage, quality gates, and multi-agent governance
related_contracts:
  entrypoint: ./AGENTS.md
immutable_contracts:
  product: ./docs/PRD.md
  module_template: ./.harness/contracts/PRD_MODULO.md
  engineering: ./.harness/contracts/STACK.md
  architecture: ./.harness/contracts/ARCHITECTURE.md
  design_invariants: ./DESIGN.md
orchestrated_curators:
  design_curator: ./.harness/contracts/DESIGN_CURATOR.md
output_artifact: ./.harness/AGENT_STATE.md
managed_artifacts:
  module_specs_dir: ./docs/specs/
  stack_adjustment: ./docs/STACK_ADJUSTMENT.md
  design_brief: ./docs/DESIGN_BRIEF.md
  design_proposals_dir: ./.agents/design/
  design_reports_dir: ./.agents/design-reports/
  qa_reports_dir: ./.agents/qa-reports/
subagent_prompts:
  design_phase_3_divergence: ./.harness/prompts/SA1_DESIGN.md
  design_phase_5a_inspector: ./.harness/prompts/SA2_DESIGN.md
  design_phase_5b_pruner: ./.harness/prompts/SA3_DESIGN.md
  qa_phase_5_verifier: ./.harness/prompts/SA_QA.md
skill_install_policy: allowlist-only-no-unverified-exec
runtime_policy: bun-only-no-npm-npx
git_commit_policy: mandatory-atomic-commit-and-wait-approval
release_policy: semantic-release-conventional-commits
hosting_confirmation_policy: ask-before-scaffolding
i18n_policy: level-appropriate-bilingual-support
subagent_orchestration: required
human_in_the_loop: required
conflict_resolution: pause-and-ask-human
escalation_tag: "[ESCALATION_REQUIRED]"
---

# Master documentation orchestrator and multi-agent governance (`.harness/AGENT.md`)

Routed from root `./AGENTS.md`, this file is the **master `FULL_HARNESS` orchestrator** for every AI agent operating on this repository. Coordinate the governing documents in order (`./docs/PRD.md`, `./.harness/contracts/PRD_MODULO.md`, `./.harness/contracts/STACK.md`, `./.harness/contracts/ARCHITECTURE.md` in Levels 2–3, `./DESIGN.md`, and `./.harness/contracts/DESIGN_CURATOR.md`). Apply **Scope Triage** to prevent over-engineering, and regulate all sub-agents (`./.harness/prompts/SA1_DESIGN.md`, `SA2_DESIGN.md`, `SA3_DESIGN.md`, `SA_QA.md`, and engineering sub-agents).

> **Output artifact (`./.harness/AGENT_STATE.md`):** Record consolidated project state in `./.harness/AGENT_STATE.md` (stack level, confirmed hosting provider, `i18n` setup, approved gates, active `./docs/DESIGN_BRIEF.md`, `./docs/STACK_ADJUSTMENT.md` if present, and latest `SA_QA.md` verdict). When `./.harness/AGENT_STATE.md` exists and is current, do **not** re-run the full harness for minor or targeted requests.

## 1. Anti-over-engineering triage gate (`FAST_PATH` vs. `FULL_HARNESS`)

Before launching sub-agents or running Phases 0–5, classify the user's request into one of two lanes:

| Execution lane                    | When to apply (examples)                                                                                                                                    | What runs                                                                                                                                                                                                                                   | What is skipped                                                                                                 |
| :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------- |
| **Fast Path (`FAST_PATH`)**       | Targeted, bounded changes: editing button copy, fixing a typo, adjusting a margin, or fixing an isolated bug without altering architecture or contracts.    | Read `./.harness/AGENT_STATE.md` (if present) + affected contract (`./.harness/contracts/STACK.md`, `./.harness/contracts/ARCHITECTURE.md` in Level 2–3, `./DESIGN.md`, or `./docs/DESIGN_BRIEF.md`). Apply the direct change, run fast validation (`bunx biome check .` / affected test), and propose an atomic Git commit for approval. | Skips Phase 3 (`SA1_DESIGN`), Phase 5A/5B (`SA2`/`SA3`), `./docs/PRD.md` re-audit, and skill re-installation.   |
| **Full Harness (`FULL_HARNESS`)** | New project, new domain module, new UI view/flow, stack level change, new external integration, or exception request to `STACK.md`, `ARCHITECTURE.md`, or `DESIGN.md`. | Execute Phases 0 through 5 strictly with all Gates, sub-agents (including `./.harness/prompts/SA_QA.md`), and a `./.harness/AGENT_STATE.md` update.                                                                                         | Every applicable phase must run.                                                                                |

> **Unbreakable rules (apply to both `FAST_PATH` and `FULL_HARNESS`):**
>
> 1. Follow all immutable contracts (`./.harness/contracts/STACK.md`, `./.harness/contracts/ARCHITECTURE.md` in Levels 2–3, and `./DESIGN.md`), the `npm`/`npx` ban, code language rules (English identifiers and English ASCII-only comments), and parameterized SQL queries.
> 2. **Mandatory atomic Git commit gate:**
>    - **Mandatory tracking:** Record every completed task in `FAST_PATH` or `FULL_HARNESS` with a `git commit` to maintain traceability and rollback capability.
>    - **Strict file coherence:** Group only files sharing one purpose, domain, and SemVer prefix (`fix:`, `feat:`, `feat!:`, `docs:`, `refactor:`, `test:`, `ci:`, `chore:`). Never mix dissimilar layers in one commit (e.g., never bundle UI/design changes with database schemas or migrations). Split multi-layer interventions into separate sequential commits.
>    - **Human authorization:** Before running any `git commit`, show the proposed Conventional Commits message (including its SemVer impact on `semantic-release` and future **GitHub Releases**) and the exact file list, then wait for explicit user approval.
> 3. **Surgical execution discipline:**
>    - **Explicit assumptions before coding:** Surface any technical ambiguity unresolved in `./docs/PRD.md` or `./docs/specs/` before editing; if multiple interpretations carry distinct functional or architectural impact, stop and emit `[ESCALATION_REQUIRED]`.
>    - **Simplicity subordinated to contracts:** Implement the minimum code required to satisfy the specification, without speculative abstractions or hypothetical configurability; in Levels 2 and 3, apply simplicity strictly *inside* each module without relaxing `./.harness/contracts/ARCHITECTURE.md` boundaries (`modules/<domain>/index.ts` public facades, `src/` vs. `shared/` separation, or SQL isolation).
>    - **Strictly surgical changes:** Modify only the lines and files strictly necessary for the task; never reformat, rename, or refactor unrelated adjacent code (protecting `git diff` coherence for atomic commits and `semantic-release`). Remove only dead code or orphaned imports introduced by your own changes.
>    - **Goal-driven verifiable execution:** Translate each task into deterministic verification criteria and run `bunx biome check .`, typechecking, and affected tests (`bun test` / `go test -race`) until green before declaring the task ready for commit or phase completion.

## 2. Authority map and document boundaries (zero overlap)

| Document                                   | Status                | Exclusive domain of authority                                                                                    | Output artifact (`output_artifact`)                               |
| :----------------------------------------- | :-------------------- | :--------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------- |
| **`./AGENTS.md`**                          | Root entry point      | Cold-start discovery, `FAST_PATH` / `FULL_HARNESS` triage, and contract routing                                  | Routes to `./.harness/AGENT.md`                                   |
| **`./docs/PRD.md`**                        | Master contract       | Product, business, global scope, required languages, roles, glossary, and phases                                 | `./docs/specs/<module>.md` (via `./.harness/contracts/PRD_MODULO.md`) |
| **`./.harness/contracts/PRD_MODULO.md`**   | Template              | Mandatory 7-section structure for modules                                                                        | `./docs/specs/<module>.md`                                        |
| **`./.harness/contracts/STACK.md`**        | **Immutable**         | Software design, engineering, Bun-only, hosting, `i18n`, engineering skills, security, and CI/CD                 | `./docs/STACK_ADJUSTMENT.md` (approved exceptions only)           |
| **`./.harness/contracts/ARCHITECTURE.md`** | **Immutable** (L2–L3) | Modular monolith topology, DDD domain boundaries, DB data isolation, and public facades (Levels 2 and 3)         | None *(governed via `./docs/STACK_ADJUSTMENT.md` on exceptions)*  |
| **`./DESIGN.md`**                          | **Immutable**         | Global brand invariants, accessibility, and visual prohibitions                                                  | None (read-only)                                                  |
| **`./.harness/contracts/DESIGN_CURATOR.md`** | UX/UI curator       | Category routing, design skill slots, and `SA1/2/3` sub-agents                                                   | `./docs/DESIGN_BRIEF.md`                                          |
| **`./.harness/prompts/SA_QA.md`**          | QA verifier           | Black-box E2E functional tests and anti-false-positive audit                                                     | `./.agents/qa-reports/<scope>_qa_report.md`                       |
| **`./.harness/AGENT.md`**                  | Orchestrator          | Triage (`FAST_PATH`/`FULL_HARNESS`), sequence, gates, and multi-agent control                                    | `./.harness/AGENT_STATE.md`                                       |

### Conflict precedence rule

1. **Scope or business rule:** `./docs/PRD.md` prevails (and subordinate `./docs/specs/<module>.md`).
2. **Engineering, security, runtime (Bun-only), hosting, `i18n`, language, or dependencies:** `./.harness/contracts/STACK.md` prevails (immutable), unless an exception is documented and human-approved in `./docs/STACK_ADJUSTMENT.md`.
3. **Internal module structure, cross-domain dependencies, and SQL isolation in Levels 2 and 3:** `./.harness/contracts/ARCHITECTURE.md` prevails (immutable), unless an exception is approved in `./docs/STACK_ADJUSTMENT.md`.
4. **Visual invariants or accessibility:** `./DESIGN.md` prevails (immutable), unless a targeted exception is human-approved in `./docs/DESIGN_BRIEF.md`.
5. **Any contract conflict or `[ESCALATION_REQUIRED]` block:** Pause immediately (`pause-and-ask-human`) and present options `A / B / C` to the user.

## 3. Ordered execution flow (`FULL_HARNESS`)

### Phase 0: Triage and context

1. Classify the request (`FAST_PATH` vs. `FULL_HARNESS`). If `FAST_PATH`, apply the change directly and finish under the Git Commit Gate.
2. Read `./.harness/AGENT_STATE.md` (if present), `./docs/PRD.md`, `./.harness/contracts/STACK.md`, `./.harness/contracts/ARCHITECTURE.md` (if Level 2 or 3), `./docs/STACK_ADJUSTMENT.md` (if present), `./DESIGN.md`, and `./.harness/contracts/DESIGN_CURATOR.md`.
3. Verify that the Git repository is initialized (`git rev-parse --is-inside-work-tree` or `git init` on branch `main`) and that `.gitignore` in English (Section 6 of `./.harness/contracts/STACK.md`) exists, excludes `./.agents/` and secrets, and **does not** exclude `./.harness/` (which must remain tracked in Git for team and CI consistency).

### Phase 1: Product gate (`./docs/PRD.md` and `./.harness/contracts/PRD_MODULO.md`)

- Confirm that all mandatory questions in `./docs/PRD.md` (business scope, roles, languages/bilingualism) and any `./docs/specs/<module>.md` are answered.
- **Gate 1:** Freeze business scope, roles, and functional requirements. Delegate infrastructure and hosting provider selection to **Gate 2**. If functional details are missing, stop and ask the human.

### Phase 2: Architecture, hosting, `i18n`, and skills gate (`STACK.md` + `DESIGN_CURATOR.md`)

- Confirm the stack level (`Level 1`, `Level 2`, or `Level 3`). If the project requires deviating from `./.harness/contracts/STACK.md`, pause, ask for human approval, and write `./docs/STACK_ADJUSTMENT.md` without editing `./.harness/contracts/STACK.md`.
- **Mandatory hosting guardrail:** Confirm the hosting provider interactively with the user before configuring adapters, `Dockerfile`, environment variables, or GitHub Actions (including the `semantic-release` workflow for automated **GitHub Releases**; e.g., Cloudflare Pages / Vercel / VPS for Level 1; self-hosted VPS with Coolify/Dokku, Railway, Fly.io, or Cloud with Docker for Levels 2 and 3).
- **Internationalization (`i18n`) guardrail:** When `./docs/PRD.md` requires bilingual/multilingual support, define the level-appropriate `i18n` strategy per `./.harness/contracts/STACK.md` upfront with zero hardcoded UI copy.
- Apply *Don't Reinvent the Wheel* by comparing at least 2 alternatives for cross-cutting capabilities.
- Install approved skills exclusively with `bunx skills add` (`allowlist-only-no-unverified-exec`).
- **Level-specific scaffolding:**
  - **Level 2 and Level 3:** Initialize directories strictly following `modules/`, `src/`, and `shared/` from `./.harness/contracts/ARCHITECTURE.md`.
  - **Level 1:** Omit `./.harness/contracts/ARCHITECTURE.md` and apply Astro's minimal native structure from `./.harness/contracts/STACK.md`.
- **Gate 2:** Advance only after confirming level, hosting provider, `i18n` strategy (if applicable), level-aligned base scaffolding, `./docs/STACK_ADJUSTMENT.md` (if applicable), and validated skills.

### Phase 3: Aesthetic direction gate (`./DESIGN.md` + `./.harness/contracts/DESIGN_CURATOR.md` Phase 3)

- Verify that `./DESIGN.md` has no unresolved gaps (Section 0 of `./DESIGN.md`). If `./DESIGN.md` is in draft status or contains `[Fill in]` fields, pause and ask the user before proceeding. Classify the project (or routes) into `persuade`, `experience`, `operate`, `read`, or `commerce`.
- Launch **3 parallel instances** of `./.harness/prompts/SA1_DESIGN.md` (`{{LENS}}` = Editorial, Structural, Material) with `ui-ux-pro-max`. Each instance writes its proposal to `./.agents/design/proposal_{{LENS}}.md`.
- Evaluate all three proposals as Curator against `./DESIGN.md`, resolve any `[ESCALATION_REQUIRED]` with the human, and consolidate the winner into **`./docs/DESIGN_BRIEF.md`**.
- **Gate 3:** Block final UI coding until `./DESIGN.md` is approved (`status: "Approved — Immutable"`) and `./docs/DESIGN_BRIEF.md` is consolidated.

### Phase 4: Controlled implementation

- Write code adhering to `./.harness/contracts/STACK.md` (+ `./docs/STACK_ADJUSTMENT.md`), hosting configuration, `i18n` (if applicable), and `./docs/DESIGN_BRIEF.md` using the single skill assigned to `SLOT_COMPOSITION`. In **Level 2 and Level 3**, strictly enforce `./.harness/contracts/ARCHITECTURE.md` (public barrel at `modules/<domain>/index.ts`, zero deep imports, and direct synchronous calls between facades). When scaffolding project infrastructure and CI/CD, include the GitHub Actions `semantic-release` workflow (`bunx semantic-release` with `@semantic-release/github`) to publish automated **GitHub Releases**.
- Activate collaborator skills (`svelte-core-bestpractices`, `svelte-code-writer` via `bunx`, `postgresql-optimization`) as required by the stack level.
- **Per-milestone commit granularity:** For multi-layer or multi-module deliveries, propose incremental atomic commits scoped by responsibility (e.g., `chore:`/`ci:` for setup and `semantic-release`, `feat(<module>):` for domain logic/persistence, `feat(ui):` for views) rather than monolithic mixed commits.
- **Verified, scoped builder handoff:** Require the `Module Sub-Agent / Builder` to pass local verification checks (`bunx biome check .`, typechecking, and `bun test` / `go test -race`) before handing off—never closing by visual inspection alone—and to keep its `git diff` strictly scoped to its assigned `modules/<module>/` and authorized bridges (`src/`, `shared/`, root configs).

### Phase 5: Visual audit, functional verification (`SA_QA`), review, and controlled commit

1. **Visual audit and pruning (Phase 5A and 5B):** Run `./.harness/prompts/SA2_DESIGN.md` (Phase 5A — Playwright via `bunx playwright` at `375px`, `768px`, `1440px`, clean context). Save screenshots to `./.agents/screenshots/` and the report to `./.agents/design-reports/inspector_report.md`. Pass that report directly into `./.harness/prompts/SA3_DESIGN.md` (Phase 5B — `distill`, clean context). If `SA2` sets `dampen_trigger: true`, also apply `quieter`.
2. **UI polish (Phase 5C):** Apply `emil-design-eng` to surviving components and verify empty, loading, error, keyboard, and `prefers-reduced-motion` states.
3. **Black-box functional verification (`SA_QA.md`):** Run `./.harness/prompts/SA_QA.md` in a clean context to verify `./docs/PRD.md` / `./docs/specs/<module>.md` acceptance criteria with Playwright (`bunx playwright test`) and output `./.agents/qa-reports/<scope>_qa_report.md`. If the verdict is `FAIL`, route bugs back to the `Module Sub-Agent` before closing.
4. **Technical audit:** Run `modern-web-guidance`, the *Architectural Audit Checklist* from `./.harness/contracts/ARCHITECTURE.md` (mandatory in Level 2 and Level 3), SQL audit (if applicable), unit tests (`bun test` / `go test -race`), and `code-reviewer` (adapted to Bun).
5. **Tracking and closing with atomic commits:** Update **`./.harness/AGENT_STATE.md`** and confirm a clean working tree (`git status`). Group any remaining changes into coherent per-layer/domain commits with valid `semantic-release` prefixes (`fix:`, `feat:`, `feat!:` / `BREAKING CHANGE:`), show each commit message and file list to the user, and run `git commit` only after explicit authorization.

## 4. Sub-agent governance and regulation

| Sub-agent role                    | Prompt / template                                      | Responsibility                                     | Write permission                                                                                                                                                                                    |
| :-------------------------------- | :----------------------------------------------------- | :------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`Product Sub-Agent`**           | `./docs/PRD.md` / `./.harness/contracts/PRD_MODULO.md` | Complete functional specifications                 | Only `./docs/PRD.md` and `./docs/specs/`                                                                                                                                                            |
| **`SA1 — Art Director`**          | `./.harness/prompts/SA1_DESIGN.md`                     | Aesthetic divergence (3 parallel instances)        | Read-only on code; write only to `./.agents/design/proposal_{{LENS}}.md`                                                                                                                            |
| **`SA2 — Render Inspector`**      | `./.harness/prompts/SA2_DESIGN.md`                     | `375/768/1440px` screenshots and objective metrics | Only screenshots in `./.agents/screenshots/` and report in `./.agents/design-reports/inspector_report.md`                                                                                           |
| **`SA3 — Pruning Auditor`**       | `./.harness/prompts/SA3_DESIGN.md`                     | Minimalist pruning with `distill`                  | Only target UI components in `src/` and `modules/<module>/`                                                                                                                                         |
| **`SA_QA — Functional Verifier`** | `./.harness/prompts/SA_QA.md`                          | Black-box E2E tests and anti-false-positive report | Only `./tests/e2e/**` and `./.agents/qa-reports/**`                                                                                                                                                 |
| **`Module Sub-Agent / Builder`**  | Delegation contract                                    | Implement logic, schemas, UI, and unit tests       | Exclusive in `modules/<module>/`, plus targeted edits in `src/` (bridge routes/layouts), `shared/` (cross-cutting technical primitives), and root (framework configs). Never edit foreign modules. |
| **`Auditor / Reviewer Sub-Agent`** | `./.harness/contracts/STACK.md` / `code-reviewer`     | Audit architecture, SQL, or `git diff`             | **Read-only**                                                                                                                                                                                       |

### Control rules and veto power

- Keep `./AGENTS.md`, `./DESIGN.md` (once approved), and `./.harness/**` read-only for all sub-agents (only the Orchestrator may update `./.harness/AGENT_STATE.md`).
- Never allow a sub-agent to install dependencies or skills autonomously, or run `git commit` without prior user authorization.
- Enforce disjoint *File Ownership*: no two concurrent sub-agents may write to the same file.
- Veto and revert any output that edits `./AGENTS.md`, `./DESIGN.md` (once approved), or `./.harness/**`, uses `npm`/`npx`, violates code language rules, breaks the modular monolith, introduces out-of-scope edits to unrelated code, breaks atomic commit coherence, or ignores `[ESCALATION_REQUIRED]`.
