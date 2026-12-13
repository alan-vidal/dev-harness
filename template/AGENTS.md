---
name: agents-root-entrypoint
version: 1.0.0
role: Lightweight cold-start entry point, FAST_PATH vs. FULL_HARNESS triage gate, and contract routing index
orchestrator: ./.harness/AGENT.md
state_artifact: ./.harness/AGENT_STATE.md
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
  qa_verifier: ./.harness/prompts/SA_QA.md
runtime_policy: bun-only-no-npm-npx
git_commit_policy: mandatory-atomic-commit-and-wait-approval
---

# AI Agent Entry Point and Governance Router (`AGENTS.md`)

Mandatory discovery file for every coding agent operating on this repository. Classify each request first to avoid loading full multi-phase orchestration instructions on minor edits.

## 1. Anti-over-engineering triage gate (`FAST_PATH` vs. `FULL_HARNESS`)

| Execution lane              | When to apply                                                                                                    | Mandatory context & execution                                                                                                                                                                                                 |
| :-------------------------- | :--------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`FAST_PATH`**             | Bounded edits (copy, typo, spacing, isolated bug fix) that do not alter contracts, architecture, or schema.      | Read `./.harness/AGENT_STATE.md` (if present) + only the single affected contract (`./DESIGN.md`, `./docs/DESIGN_BRIEF.md`, or `./.harness/contracts/STACK.md`; add `./.harness/contracts/ARCHITECTURE.md` only in Levels 2–3). Apply surgically, verify locally, and propose an atomic commit. Skip `./.harness/AGENT.md` Phases 0–5. |
| **`FULL_HARNESS`**          | New project, domain module, UI view/flow, stack level change, external integration, or contract exception.       | Load and execute **`./.harness/AGENT.md`** strictly across Phases 0–5, Gates 1–3, clean-context sub-agents, and `./.harness/AGENT_STATE.md` updates.                                                                          |

## 2. Unbreakable rules (apply to both lanes)

1. **Bun-only & Bun-First:** Run all commands, tests, and skill installs exclusively with `bun` and `bunx` (`npm`, `npx`, `yarn`, `pnpm` prohibited). Prefer native Bun APIs before adding external packages.
2. **Immutable contracts & code standards:** Never modify `./AGENTS.md`, `./DESIGN.md` (once approved), or `./.harness/**` (only the orchestrator updates `./.harness/AGENT_STATE.md`). Use English identifiers, ASCII-only English comments, Zod validation, and 100% parameterized SQL.
3. **Surgical execution discipline:** Emit `[ESCALATION_REQUIRED]` on unresolved spec ambiguity; write minimum code strictly inside module boundaries (`./.harness/contracts/ARCHITECTURE.md` in Levels 2–3); never touch unrelated adjacent lines; pass `bunx biome check .`, typechecking, and `bun test` / `go test -race` before handoff or commit.
4. **Mandatory atomic Git commit gate:** Scope every commit to a single domain/layer with a valid `semantic-release` Conventional Commits prefix; present the commit message, SemVer impact, and file list, and **wait for explicit human approval** before running `git commit`.

## 3. Governance routing index

| Path                                                                                 | Role & authority                                                                                      |
| :----------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------- |
| `./.harness/AGENT.md`                                                                | Full `FULL_HARNESS` master orchestrator (Phases 0–5, Gates 1–3, sub-agent regulation, and veto rules) |
| `./.harness/AGENT_STATE.md`                                                          | Consolidated runtime project state (tracked in Git; preserved on `update`)                            |
| `./DESIGN.md`                                                                        | Root visual identity, contrast, and accessibility invariants (preserved on `update`)                  |
| `./docs/PRD.md` & `./docs/specs/`                                                    | Master functional requirements SSOT and modular specs (preserved on `update`)                         |
| `./docs/DESIGN_BRIEF.md` & `./docs/STACK_ADJUSTMENT.md`                              | Phase 3 consolidated design brief and human-approved stack exceptions (generated on demand)           |
| `./.harness/contracts/{STACK.md, ARCHITECTURE.md, DESIGN_CURATOR.md, PRD_MODULO.md}` | Immutable stack/CI rules, L2–L3 modular monolith topology, UX skill curator, and 7-section template   |
| `./.harness/prompts/{SA1_DESIGN.md, SA2_DESIGN.md, SA3_DESIGN.md, SA_QA.md}`         | Clean-context design & black-box Playwright QA prompts (ephemeral outputs in gitignored `./.agents/`) |
