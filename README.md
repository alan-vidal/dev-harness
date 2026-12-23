# `dev-harness`

**Multi-agent governance system, 11-layer SSOT contracts, closed-loop engineering, structured memory, and deterministic Bun CLI for AI-assisted software development.**

`dev-harness` standardizes how coding agents (Claude Code, Cursor, Gemini CLI, Windsurf, OpenCode, and others) plan, design, build, audit, and evolve web and backend applications. It combines a **thin 3-lane root router (`AGENTS.md`)**, **11-layer modular monolith contracts (`.harness/contracts/`)**, **closed verification loops with model-tiered sub-agents (`.harness/prompts/`)**, **L1–L3 structured memory & self-learning (`.harness/memory/`)**, and **zero-token deterministic enforcement (`bin/cli.ts` + `ast-grep`)**.

---

## Key Capabilities

1. **Three-Lane Layer-Aware Triage (`AGENTS.md`):**
   - **`FAST_PATH`:** Bounded single-layer fix with zero schema/facade/IAM/event changes.
   - **`MODULE_PATH`:** Incremental feature or module in an initialized project (reuses locked `DESIGN_BRIEF.md`, skips 3x `SA1_DESIGN` divergence).
   - **`BOOTSTRAP_PATH`:** Greenfield project, stack level change (`L1 -> L2 -> L3`), or major redesign.
2. **Canonical 11-Layer Architecture (`ARCHITECTURE.md`):** Explicit path mapping across Presentation, Edge/Middleware, Application/Controllers, Domain, Integration & Async Events, Persistence, Security & IAM (`ActorContext` + atomic `requirePermission`), Observability & Errors (`AppError` + `pg-error.ts` + `shared/logger/`), Cache & Performance, Intelligence/AI, and Infrastructure/DevOps — with **Unified Split Barrels** (`$modules/<d>` server-only vs. `$modules/<d>/client` client-safe), **Gate 2B Day-0 Foundations**, and **Pre-Prod Hardening Gate**.
3. **Closed-Loop Engineering:**
   - **Inner Loop (`SA_BUILDER`, max 3 retries):** Biome / `golangci-lint` + typecheck + `dev-harness check --arch` + unit tests.
   - **Closed Visual Loop (`SA2 -> SA3 -> SA2`, max 2 cycles, delta routes only):** Strict UI-only write permissions for `SA3`.
   - **Parallel Verification (`SA_QA || SA_AUDITOR`, max 3 cycles):** Black-box E2E with output budgeting + read-only architectural/SQL/IAM diff review.
4. **Structured L1–L3 Memory, Domain Wiki & Self-Learning:**
   - **L1 Hot State:** `.harness/AGENT_STATE.md` (<= 120 lines, snapshot including `toolchain_profile`).
   - **L2 Working Memory:** `.harness/memory/CURRENT_HANDOFF.md` (<= 60 lines, session checkpoint + `last_task_completed`).
   - **L3 On-Demand Memory:** `DECISIONS.md` (5-line ADRs), `EXEMPLARS.md` (golden file pointers), `docs/wiki/` (compounding domain wiki + operational security/motion glossary `docs/wiki/glossary/security-and-motion.md` + gitignored `docs/raw/private/`), and auto-generated `.agents/repo_map.md`.
   - **Tactical Tasks (`PRD_TASKS.md`):** Layer-ordered `docs/specs/<module>.tasks.md` with convergence check before handoff.
   - **Toolchain Profiles (XOR in Gate 2):** Choose `"bun-biome"` (Bun + Biome + `bun test`) **XOR** `"vite-plus"` (`vp dev/build/lint/fmt/test` with Oxlint/Oxfmt/Vitest, zero `biome.json`).
   - **Self-Learning Promotion Ladder:** Capture recurring issues in `.harness/memory/lessons.jsonl` -> promote to deterministic linter/`ast-grep` rules (0 tokens) or layer-scoped rules (`.harness/memory/rules/*.md`) via `dev-harness learn`.

---

## CLI Commands (Bun-Exclusive)

```bash
# Install into a target project (use `--level l1` for lightweight Astro/static sites)
bunx github:alan-vidal/dev-harness install [--level l1|full]

# Refresh governance files & ast-grep rules from latest SemVer tag or pinned --ref <tag|sha>
bunx github:alan-vidal/dev-harness update [--ref v0.4.0]

# Validate integrity, anti-rot (EXEMPLARS/sunset_date/drift), debt ratchet, and architecture/AST
# Add `--changed` for brownfield PRs or `--snapshot-debt` to lock .harness/debt-budget.json ceiling
bunx github:alan-vidal/dev-harness check --arch --strict [--changed] [--snapshot-debt]

# Generate compact .agents/repo_map.md (public facades, grouped routes, module DAG)
bunx github:alan-vidal/dev-harness map

# Zero-token environment preflight (Bun, git, Biome, ast-grep, lefthook, Go L3, .env parity)
bunx github:alan-vidal/dev-harness doctor --strict

# Inspect .harness/memory/lessons.jsonl for promotion candidates and archive promoted lessons
bunx github:alan-vidal/dev-harness learn [--prune]

# Scaffold minimal Day-0 Gate 2B foundations (ALS logger, Error.cause, runAction/runApiHandler/guarded wrappers, auth context, flags registry, partitioned audit SQL)
bunx github:alan-vidal/dev-harness scaffold --gate2b

# Enforce sub-agent write_permissions (incl. untracked files & --modules a,b) and zero-downtime SQL guardrails
bunx github:alan-vidal/dev-harness verify-diff --agent SA_BUILDER --modules <modA,modB>
```

---

## Deployed Project Topology

```text
<project-root>/
├── AGENTS.md                        # [ROOT | OVERWRITTEN] <= 60 lines: 3-lane triage & cold-start router
├── DESIGN.md                        # [ROOT | PRESERVED] Visual invariants SSOT
├── docs/                            # [VISIBLE | PRESERVED] PRD.md, specs/ (*.md + *.tasks.md), wiki/ (L3 on-demand), raw/{public,private}
├── .harness/                        # [HIDDEN | GIT] Governance engine, memory, and deterministic rules
│   ├── AGENT.md                     # [OVERWRITTEN] Master orchestrator (lazy loading, closed loops)
│   ├── AGENT_STATE.md               # [PRESERVED] L1 Hot State (<= 120 lines)
│   ├── contracts/                   # [OVERWRITTEN] ARCHITECTURE, STACK, DESIGN_CURATOR, PRD_MODULO, PRD_TASKS, WIKI_MEMORY
│   ├── prompts/                     # [OVERWRITTEN] SA1_DESIGN, SA2_DESIGN, SA3_DESIGN, SA_BUILDER, SA_QA, SA_AUDITOR
│   ├── memory/                      # [PRESERVED] CURRENT_HANDOFF.md, DECISIONS.md, EXEMPLARS.md, lessons.jsonl, rules/
│   └── rules/                       # [OVERWRITTEN] 15 ast-grep YAML rules (security, boundaries, timeouts, tx I/O, double-cast, anti-suppression, debt)
└── .agents/                         # [HIDDEN | .gitignore] repo_map.md, skills/, design/, screenshots/, qa-reports/
```

---

## Local Development & Tests

```bash
bun run lint && bun run typecheck && bun run knip && bun test --coverage
```
