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
# Install into a target project (use `--level l1` for Astro/static; `--ides all|none|claude,gemini,copilot,cursor,windsurf`)
bunx github:alan-vidal/dev-harness install [--level l1|full] [--ides claude,gemini,copilot]

# Refresh governance files from SemVer tag/SHA (supports --dry-run, backs up local edits, cleans orphans, migrates)
bunx github:alan-vidal/dev-harness update [--ref v1.2.0] [--dry-run]

# Safely remove all harness-tracked files via .harness/manifest.lock.json without touching business code
bunx github:alan-vidal/dev-harness uninstall [--dry-run] [--include-memory]

# Validate SHA-256 governance integrity, anti-rot, debt ratchet, architecture, AST & transitive OSS licenses
bunx github:alan-vidal/dev-harness check --arch --strict [--changed] [--snapshot-debt] [--licenses]

# Generate offline CycloneDX 1.5 SBOM JSON (zero external calls)
bunx github:alan-vidal/dev-harness sbom [--out .agents/sbom.cdx.json]

# Generate compact .agents/repo_map.md (--scope <slug> for >40 modules) & L3 .agents/harness_map.md (--wiki, --harness, --self)
bunx github:alan-vidal/dev-harness map [--wiki] [--harness] [--self] [--scope <slug>]

# Zero-token environment preflight (Bun, git, Biome, ast-grep, lefthook, Go L3, .env parity)
bunx github:alan-vidal/dev-harness doctor --strict

# Inspect .harness/memory/lessons/ & lessons.jsonl for promotion candidates and archive promoted lessons
bunx github:alan-vidal/dev-harness learn [--prune]

# Scaffold Day-0 Gate 2B foundations (TS L2: ALS logger, wrappers, resilience, SA2, k6; Go L3: --level go)
bunx github:alan-vidal/dev-harness scaffold --gate2b [--level ts|go]

# Enforce sub-agent write_permissions, zero-downtime SQL, package.json scripts & auditable escalations
bunx github:alan-vidal/dev-harness verify-diff --agent SA_BUILDER --modules <modA,modB> [--approved-escalation INC-123 --reason "..."]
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
│   ├── memory/                      # [PRESERVED] Append-by-file decisions/, exemplars/, lessons/, escalations/, rules/ (0 merge conflicts)
│   ├── manifest.lock.json           # [OVERWRITTEN] SHA-256 governance integrity manifest (for check, rollback & uninstall)
│   └── rules/                       # [OVERWRITTEN] 25 ast-grep YAML rules (TS/Svelte/CSS/HTML + 5 Go L3 rules: security, N+1, concurrency, timeouts)
└── .agents/                         # [HIDDEN | .gitignore] handoff.md (local), repo_map.md, harness_map.md (L3 jump index), sbom.cdx.json, harness-backups/, skills/, reports/
```

---

## Local Development & Tests

```bash
bun run lint && bun run typecheck && bun run knip && bun test --coverage
```
