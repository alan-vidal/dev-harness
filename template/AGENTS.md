---
name: agents-root-entrypoint
version: 2.0.0
role: Thin cold-start router (<= 60 lines), 3-lane layer-aware triage, and memory bootstrap
orchestrator: ./.harness/AGENT.md
state_artifact: ./.harness/AGENT_STATE.md
handoff_artifact: ./.harness/memory/CURRENT_HANDOFF.md
immutable_contracts:
  design_invariants: ./DESIGN.md
  engineering: ./.harness/contracts/STACK.md
  architecture: ./.harness/contracts/ARCHITECTURE.md
related_contracts:
  product: ./docs/PRD.md
  design_curator: ./.harness/contracts/DESIGN_CURATOR.md
  module_template: ./.harness/contracts/PRD_MODULO.md
  design_brief: ./docs/DESIGN_BRIEF.md
  stack_adjustment: ./docs/STACK_ADJUSTMENT.md
---

# AI Agent Entry Point & Layer-Aware Router (`AGENTS.md`)

**Cold-start sequence:** Read `./.harness/AGENT_STATE.md` (L1) and `./.harness/memory/CURRENT_HANDOFF.md` (L2, if non-empty) first. If `./.agents/repo_map.md` is missing or stale, run `dev-harness map` before exploring files.

## 1. Three-Lane Layer-Aware Triage Gate (SSOT)

Classify by **highest-risk architectural layer touched** (never downgrade IAM, Persistence, or Integration by line count):

| Lane | Trigger Criteria | Mandatory Context (Lazy-Loaded) | Execution |
| :--- | :--- | :--- | :--- |
| **`FAST_PATH`** | Single-layer bounded fix (UI copy/CSS, or isolated single-module logic fix with **zero** schema, facade, IAM, or event changes). | `AGENT_STATE.md` + single affected contract (`DESIGN.md`/`DESIGN_BRIEF.md` for UI; `STACK.md` + `ARCHITECTURE.md` for L2–L3 code) + matching `.harness/memory/rules/<layer>.md`. | Surgical edit -> active profile linter (`biome` / `vp lint`) + typecheck + `dev-harness check --arch --changed` + affected test -> atomic commit gate. |
| **`REFACTOR_PATH`** | Behavior-preserving structural refactor, module split, dead-code/flag removal, or debt paydown across 1+ modules (**zero** new business behavior). | `AGENT_STATE.md` + `ARCHITECTURE.md` + `.agents/repo_map.md` (skip `SA1`–`SA3` design ceremony). | Characterization tests green -> surgical refactor -> `check --arch --strict` + `verify-diff --agent SA_BUILDER --modules <a,b>` + characterization tests -> commit. |
| **`MODULE_PATH`** | New module, view, endpoint, migration, IAM rule, async event, or integration in an **initialized project** (Gates 1–3 green, `DESIGN_BRIEF.md` locked). | Load `./.harness/AGENT.md` (`MODULE_PATH`). Skip Phase 2 setup and `SA1_DESIGN` 3x divergence. | Spec -> `SA_BUILDER` (Inner Loop + `verify-diff`) -> delta `SA2`/`SA3` (only if new screens/layout changed) -> parallel `SA_QA` + `SA_AUDITOR` -> update memory & commit. |
| **`BOOTSTRAP_PATH`** | Greenfield project, stack level upgrade (L1->L2->L3), major redesign, or contract exception. | Load `./.harness/AGENT.md` (`BOOTSTRAP_PATH`). | Full Phases 0–5, Gates 1–3, `SA1_DESIGN` 3x, closed loops, and memory init. |

> **Tie-breaker:** If a task spans 2+ layers or is ambiguous, default to `MODULE_PATH` (or `BOOTSTRAP_PATH` if uninitialized) or emit `[ESCALATION_REQUIRED]`.

## 2. Unbreakable Invariants (All Lanes)

1. **Runtime & Quality:** Follow `./.harness/contracts/STACK.md` (Bun-only, English identifiers, ASCII-only English comments, Zod, parameterized SQL, small focused functions).
2. **Immutability:** Never modify `./AGENTS.md`, `./DESIGN.md` (once locked), or `./.harness/{AGENT.md,contracts/**,prompts/**,rules/**}`. Only the Orchestrator updates `./.harness/AGENT_STATE.md` and `./.harness/memory/**`.
3. **Surgical & Verified:** Emit `[ESCALATION_REQUIRED]` on spec ambiguity. Never declare completion without green local checks and explicit human approval before `git commit`.
4. **Reuse-First & Split Barrels:** Check `shared/`, `modules/core/`, and `src/lib/components/` before creating primitives. Import modules strictly via `$modules/<d>` (server) or `$modules/<d>/client` (client-safe); `.svelte` files MUST never import server barrels.
5. **Security & Observability Floor:** Enforce RBAC via `requirePermission` / `hasPermission` (never hardcoded `roles.includes(...)`), zero `console.*` in production code (use `shared/logger/`), and zero hardcoded secret fallbacks.

## 3. Governance Index

- **Orchestrator & Loops:** `./.harness/AGENT.md`
- **Contracts:** `./.harness/contracts/{STACK.md, ARCHITECTURE.md, DESIGN_CURATOR.md, PRD_MODULO.md, PRD_TASKS.md, WIKI_MEMORY.md}`
- **Sub-Agent Prompts:** `./.harness/prompts/{SA1_DESIGN.md, SA2_DESIGN.md, SA3_DESIGN.md, SA_BUILDER.md, SA_QA.md, SA_AUDITOR.md}`
- **Memory & Self-Learning:** `./.harness/AGENT_STATE.md`, `./.harness/memory/{CURRENT_HANDOFF.md, DECISIONS.md, EXEMPLARS.md, lessons.jsonl, rules/}`, `./docs/wiki/index.md` (L3 on-demand), `./.harness/rules/` (`ast-grep`)
