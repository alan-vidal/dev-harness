# `dev-harness`

[![Release](https://img.shields.io/github/v/release/alan-vidal/dev-harness?label=version&color=0f766e)](https://github.com/alan-vidal/dev-harness/releases)
[![CI](https://github.com/alan-vidal/dev-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/alan-vidal/dev-harness/actions/workflows/ci.yml)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun%20%3E%3D1.0-f9f1e1?logo=bun&logoColor=14151a)](https://bun.sh)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

**Deterministic engineering governance, 5-lane AI orchestration, L1–L3 team memory, and 31 `ast-grep` rule files (55 rules) — built exclusively on Bun for Day-1 speed and Day-2 maintainability.**

| Real Engineering Pain | How `dev-harness` Solves It | Measured Impact |
| :--- | :--- | :--- |
| **Architectural drift & spaghetti code** | 11-layer topology, Split Barrels (`$modules/<d>` vs `/client`), DAG cycle detection, and 31 TS/Go/CSS/HTML `ast-grep` rule files (55 rules). | Enforced in **`~80–130 ms`** locally & in CI (`0` LLM tokens). |
| **Runaway token bills & context rot** | Thin cold-start router (`AGENTS.md`), lazy-loaded contracts, and auto-generated L3 jump maps (`repo_map.md` + `harness_map.md`). | **`1,770` tokens** cold-start L2/L3 (**`519`** on L1) vs `~32,846` full template (**-91.4%** on Day-2 rule lookups). |
| **Day-2 tech debt & multi-dev merge conflicts** | Append-by-file team memory (`decisions/`, `exemplars/`, `lessons/`, `registry.d/`), expiring feature flags, and brownfield `.harness/debt-budget.json` ratchet. | **`0` merge conflicts** across parallel PRs; full CI works incrementally on legacy repos. |
| **Security & supply-chain blind spots** | SHA-256 governance lockfile, `verify-diff` write-scope + SQL/auth escalations, multi-tenant query & webhook HMAC checks, offline CycloneDX 1.5 SBOM, and OSS license gate. | Blocks unsafe SQL, `GPL`/`AGPL`/`SSPL`/`BSL`, `postinstall` RCE, `eval`, and tampered rules before merge. |

> [!TIP]
> **Quick Start in 1 Command** — installs the latest release interactively (choose L1/L2/L3, optional IDE shims, optional Gate 2B scaffold, then runs `map` + `doctor` automatically):
> ```bash
> bunx github:alan-vidal/dev-harness init
> ```
> *Need a specific version or non-interactive CI?* Pin `#v1.3.0` or pass flags: `bunx github:alan-vidal/dev-harness#v1.3.0 init --level l2 --ides claude,gemini --yes`. Even when you install without `#vX.Y.Z`, deployed `lefthook.yml` and `.github/workflows/ci.yml` automatically pin the installed version for deterministic CI.

### Multi-Agent & Multi-IDE Compatibility (Optional — Change Anytime via `ides`)

IDE shims are **100% optional** (`AGENTS.md` works out of the box with any agent). Select them during `init` or add/remove them anytime later with `bunx github:alan-vidal/dev-harness ides`:

| Coding Agent / IDE | Discovery File Managed by `init` / `ides` | Selector (`ides` / `--ides`) |
| :--- | :--- | :--- |
| **Claude Code** | `CLAUDE.md` | `1` / `claude` |
| **Gemini CLI / Antigravity** | `GEMINI.md` | `2` / `gemini` |
| **GitHub Copilot** | `.github/copilot-instructions.md` | `3` / `copilot` |
| **Cursor** | `.cursor/rules/dev-harness.mdc` | `4` / `cursor` |
| **Windsurf** | `.windsurfrules` | `5` / `windsurf` |
| **OpenCode / Generic AGENTS.md** | `AGENTS.md` *(always installed at root)* | `none` / `Enter` |

---

## Key Capabilities at a Glance

| Pillar | What Ships Out of the Box |
| :--- | :--- |
| **5-Lane Layer-Aware Triage** | Routes every task by highest-risk layer touched: `FAST_PATH` (bounded fix), `INCIDENT_PATH` (break-glass P0 + 72h post-mortem), `REFACTOR_PATH` (debt paydown / module split), `MODULE_PATH` (incremental feature), and `BOOTSTRAP_PATH` (Day-0 greenfield / level upgrade). |
| **11-Layer Architecture & Compact Mode** | Strict path mapping for L2 (SvelteKit + Bun + PostgreSQL/Drizzle) and L3 (Go `internal/modules/` + SvelteKit/Astro + AI), **Unified Split Barrels** (`$modules/<d>` server-only vs `$modules/<d>/client` client-safe), plus **4-file Compact Module Mode** (`<= 250 LOC` CRUDs) to avoid DDD over-engineering. |
| **Closed Loops & Disjoint Permissions** | Model-tiered sub-agents (`SA1`–`SA3`, `SA_BUILDER`, `SA_QA`, `SA_AUDITOR`) with hard retry circuit breakers (`max_loop_iterations`), disjoint `write_permissions`/`forbidden_writes`, and deterministic `verify-diff` enforcement. |
| **Shift-Left Deterministic Security** | **31 `@ast-grep/cli` rule files (55 rules)** (incl. Astro `set:html`, DOM XSS, command injection, AI SDK Layer 10, Go shell/SQL concat & `//nolint`), fail-closed SHA-256 `.harness/manifest.lock.json` w/ anti-path-traversal, decoupled `.harness/ecosystem.json`, **hybrid external skill admission gate** (`skill-audit` + on-demand `SA_SKILL_AUDITOR` + SHA-256 adapters), multi-tenant `repository.ts`/compact `service.ts` & unbounded `SELECT` checks, webhook HMAC check, conditional `i18n` check, CSRF/CORS/HSTS & SSRF Day-0 scaffolds, `lefthook.yml`, `gitleaks`, SHA-40 pinned CI + `govulncheck`, `CODEOWNERS`, offline CycloneDX 1.5 SBOM (`bun.lock` + `.bun/` + `go.mod`), audited `trustedDependencies` allowlist, and transitive OSS license blocking. |
| **L1–L3 Zero-Conflict Memory & Graphs** | Gitignored local `.agents/handoff.md`, append-by-file `.harness/memory/{decisions,exemplars,lessons,escalations}/`, auto-indexed `docs/wiki/`, auto-generated `.agents/repo_map.md` (auto-compressed `> 40` modules + `--scope`), L3 `.agents/harness_map.md` (`<= 700` tokens), and `dev-harness learn` promotion ladder. |

---

## Workflows & Execution Paths

### 1. Five-Lane Triage Decision Tree (`AGENTS.md`)

```mermaid
flowchart TD
  Start["Incoming Task (Read AGENTS.md + AGENT_STATE.md)"] --> Risk{"Classify Highest-Risk Layer"}
  Risk -->|"P0 outage / security hotfix"| Inc["INCIDENT_PATH (Skip SA1-SA3 & full spec)"]
  Risk -->|"Single-layer fix (0 schema/IAM/facade)"| Fast["FAST_PATH (1 contract + 1 scoped rule)"]
  Risk -->|"Debt paydown / split (0 new behavior)"| Ref["REFACTOR_PATH (Characterization tests)"]
  Risk -->|"New module / API / migration / IAM"| Mod["MODULE_PATH (Reuse locked DESIGN_BRIEF)"]
  Risk -->|"Greenfield / L1->L2->L3 / redesign"| Boot["BOOTSTRAP_PATH (Gates 1 -> 2 -> 2B -> 3)"]

  Inc --> IncExec["Repro test -> Minimal fix -> check --changed -> verify-diff --approved-escalation INC-XXX"]
  Fast --> FastExec["Surgical edit -> linter + typecheck + check --changed -> affected test"]
  Ref --> RefExec["Refactor -> check --arch --strict -> verify-diff --modules a,b"]
  Boot --> BootScaf["scaffold --gate2b (--level ts|go) -> SA1 3x divergence -> Lock DESIGN.md"]
  BootScaf --> Mod
  Mod --> Build["Phase 4-5 Closed Build & Verification Loops"]

  IncExec --> Commit["Atomic Conventional Commit Gate (Human Approval) + 72h ADR"]
  FastExec --> Commit
  RefExec --> Commit
  Build --> Commit
```

### 2. Closed Build & Verification Loops (Phases 4–5)

```mermaid
flowchart LR
  Spec["Spec + harness_map.md + repo_map.md"] --> Builder["SA_BUILDER (Phase 4 - reasoning)"]
  Builder --> Inner["Inner Loop (max 3): Lint + Typecheck + check --changed + Unit Tests"]
  Inner -->|"Fail"| Builder
  Inner -->|"Pass"| DoD["Full Gate: check --arch --strict + verify-diff"]
  DoD --> UiCheck{"UI Touched?"}
  UiCheck -->|"Yes"| Visual["SA2 (scripts/visual-audit.ts 0-tok) -> SA3 (UI-only) -> SA2 (max 2)"]
  UiCheck -->|"No"| Parallel
  Visual --> Parallel["Parallel Meso-Loop (max 3): SA_QA (E2E fast) || SA_AUDITOR (Semantic reasoning)"]
  Parallel -->|"Fail -> Log lessons/*.json"| Builder
  Parallel -->|"Pass"| Mem["dev-harness map + ADR in decisions/ + Human Commit Gate"]
```

### 3. Context Economy & Self-Learning Promotion Ladder

```mermaid
flowchart LR
  L1["L1 Cold-Start (AGENT_STATE.md <= 120L)"] --> L2["L2 Local Handoff (.agents/handoff.md)"]
  L2 --> Maps["L3 On-Demand Maps (repo_map.md + harness_map.md <= 700 tok)"]
  Maps --> Work["Execution & Verification"]
  Work -->|"Recurring issue"| Inbox["Append-by-file .harness/memory/lessons/*.json"]
  Inbox --> Learn["dev-harness learn (count >= 2)"]
  Learn -->|"Human Approval"| ZeroTok["Promote to Biome / ast-grep Rule (0 LLM Tokens)"]
  Learn -->|"Prune promoted"| Archive["dev-harness learn --prune -> lessons.archive.jsonl"]
```

---

## Workspace Topology & Code Anatomy

### Deployed Project Topology (Synced with `bin/lib/manifest.ts` & `template/manifest.json`)

```text
<project-root>/
├── AGENTS.md                        # [OVERWRITTEN on update] <= 60 lines: 5-lane router (slim L1 variant on --level l1)
├── CLAUDE.md / GEMINI.md / ...      # [OVERWRITTEN on update] Thin IDE shims (--ides claude,gemini,copilot|all|none)
├── DESIGN.md                        # [PRESERVED on update] Visual invariants & A11y SSOT
├── .gitignore                       # [PRESERVED / merged] Ignores .agents/, docs/raw/private/, .env; tracks .harness/
├── lefthook.yml                     # [PRESERVED / pin-synced] Portable Bun pre-commit (check --arch --changed + gitleaks) & commit-msg
├── .github/
│   ├── CODEOWNERS                   # [PRESERVED on update] Protects .harness/, shared/auth/, migrations/
│   ├── dependabot.yml               # [PRESERVED on update] Weekly npm/GitHub Actions dependency PRs
│   └── workflows/ci.yml             # [PRESERVED / pin-synced] SHA-40 pinned CI: check --strict --licenses, sbom, knip, jscpd, audit, gitleaks
├── docs/
│   ├── PRD.md                       # [PRESERVED on update] Product scope, RBAC matrix, i18n & module map
│   ├── specs/                       # [PRESERVED on update] <module>.md specs + <module>.tasks.md tactical checklists
│   ├── wiki/                        # [PRESERVED on update] L3 domain wiki (auto-indexed by dev-harness map --wiki)
│   └── raw/
│       ├── public/                  # [PRESERVED on update] Untrusted reference inputs (scanned for secrets)
│       └── private/                 # [.gitignore] Private/PII raw sources (never committed)
├── .harness/                        # [GIT-TRACKED] Governance engine, memory & deterministic rules
│   ├── AGENT.md                     # [OVERWRITTEN on update] Master orchestrator (lazy loading, Phases 0-5, INCIDENT/REFACTOR lanes)
│   ├── AGENT_STATE.md               # [PRESERVED on update] L1 slow-changing structural state (<= 120L, 0 session churn)
│   ├── sgconfig.yml                 # [OVERWRITTEN on update] ast-grep config (deprecated .harness/rules/sgconfig.yml auto-removed on update)
│   ├── manifest.lock.json           # [OVERWRITTEN on update] SHA-256 integrity checksums (used by check, rollback & uninstall)
│   ├── debt-budget.json             # [OPTIONAL | PRESERVED] Brownfield ratchet ceiling (archIssues, softWarnings, astGrepIssues)
│   ├── contracts/                   # [OVERWRITTEN on update] 7 SSOT contracts (L1 installs STACK + DESIGN_CURATOR only)
│   ├── prompts/                     # [OVERWRITTEN on update] 7 sub-agent prompts (incl. on-demand SA_SKILL_AUDITOR; L1 installs SA1-SA3 + SA_QA + SA_SKILL_AUDITOR)
│   ├── rules/                       # [OVERWRITTEN on update] 31 ast-grep YAML rule files / 55 rules (14 files on L1; 31 on L2/L3)
│   └── memory/                      # [PRESERVED on update] Zero-conflict append-by-file memory
│       ├── decisions/               # 1 ADR file per decision (legacy DECISIONS.md supported)
│       ├── exemplars/               # 1 golden pointer per file (legacy EXEMPLARS.md supported)
│       ├── lessons/                 # 1 lesson JSON per pattern (legacy lessons.jsonl supported)
│       ├── escalations/             # Immutable audit JSON from verify-diff --approved-escalation <TICKET>
│       ├── skills/                  # Preserved SHA-256 skill adapters (<slug>.adapter.md <= 40L, 0 merge conflicts)
│       └── rules/                   # Layer-scoped rules (domain.md, persistence.md, ui.md, iam.md; <= 50L / <= 15 bullets)
└── .agents/                         # [.gitignore] Ephemeral local handoff.md, repo_map.md, harness_map.md, sbom.cdx.json, backups, reports
```

### Code Anatomy by Stack Level

| Level 1: Minimal Astro (`--level l1`) | Level 2: Modular Monolith (`--level full`) | Level 2: Compact CRUD (`<= 250 LOC`) | Level 3: Go Backend + Frontend |
| :--- | :--- | :--- | :--- |
| `src/pages/**/*.astro`<br>`src/layouts/**/*.astro`<br>`src/components/**`<br>`src/i18n/**` | `modules/<d>/index.ts` *(server)*<br>`modules/<d>/client.ts` *(client)*<br>`modules/<d>/{contracts,domain,application,infrastructure,ui,tests}/`<br>`src/routes/**` & `shared/**` | `modules/<d>/index.ts`<br>`modules/<d>/client.ts`<br>`modules/<d>/schema.ts`<br>`modules/<d>/service.ts` *(expand to 6 dirs once > 250 LOC)* | `cmd/api/main.go`<br>`internal/modules/<d>/{domain,application,infrastructure}/`<br>`internal/{transport,workflows,workers,shared}/`<br>`frontend/src/**` |

---

## Complete CLI Reference (Bun-Exclusive)

Every command and flag below is verified directly against [`bin/cli.ts`](./bin/cli.ts).

| Command | Flags | When to Use | What It Validates / Generates | LLM Tokens |
| :--- | :--- | :--- | :--- | :---: |
| **`init` / `install`** `[dir]` | `--level l1\|l2\|l3\|full`<br>`--db postgresql\|mysql\|sqlite\|mongodb\|none`<br>`--ides <list\|all\|none>`<br>`--scaffold` `--yes` (`-y`) | Day-0 setup in a new or legacy repo (`init` runs interactive wizard in TTY + `map` + `doctor` in 1 step). | Copies governance/project files, writes `.harness/manifest.lock.json` (SHA-256), merges `.gitignore` (incl. DB backup ignores), sets `stack_level` & `database_engine`, creates optional IDE shims & slim L1 router. | `0` |
| **`ides`** `[dir]` `[list\|all\|none]` | `--set <list\|all\|none>` | Add, switch, or remove IDE shims anytime after install (interactive menu in TTY if omitted). | Creates selected IDE shims, removes deselected shims, and updates `.harness/manifest.lock.json` SHA-256 hashes cleanly. | `0` |
| **`update`** `[dir]` | `--local`<br>`--ref <tag\|sha>`<br>`--level <lvl>` `--ides <list>`<br>`--dry-run` | Upgrade harness safely between SemVer tags or commit SHAs. | Previews (`--dry-run`), backs up customized governance to `.agents/harness-backups/`, refreshes templates, syncs hook/CI version pins, runs migrations, removes orphans/deprecated files. | `0` |
| **`uninstall`** `[dir]` | `--dry-run`<br>`--include-memory` | Cleanly remove harness files without touching app code. | Removes tracked files recorded in `.harness/manifest.lock.json` (preserves `.harness/memory/` unless `--include-memory`). | `0` |
| **`check`** `[dir]` | `--arch` `--strict`<br>`--changed`<br>`--snapshot-debt`<br>`--licenses`<br>`--db-policy` `--prod` | Pre-commit (`--changed`), PR/CI (`--arch --strict --licenses --db-policy`), or prod cutover (`--prod`). | SHA-256 lockfile, frontmatter paths, token/line budgets, `.gitignore`, canonical lesson schema, exemplars/flags/sunset dates, version drift, wiki links/secrets, TS/Go boundaries, DAG cycles, multi-tenant repo & unbounded `SELECT`, webhook HMAC, conditional `i18n`, SQL/schema migrations (un-ratcheted security blockers), 31 `ast-grep` rule files (55 rules), debt ratchet, OSS licenses, multi-engine DB posture (`--db-policy`), and production attestation (`--prod`). | `0` |
| **`verify-diff`** `[dir]` | `--agent <ID>` or `--pr-gate`<br>`--base <ref>`<br>`--module` / `--modules a,b`<br>`--files a,b`<br>`--approved-escalation <TICKET>`<br>`--reason "..."` | Before sub-agent handoff, PR CI gate, `REFACTOR_PATH` splits, or `INCIDENT_PATH` hotfixes. | Enforces sub-agent `write_permissions`/`forbidden_writes`, blocks unapproved destructive SQL, `package.json` install hooks, sensitive auth/infra edits, and control-plane tampering; writes `.harness/memory/escalations/<TICKET>.json`. | `0` |
| **`map`** `[dir]` | `--wiki`<br>`--harness`<br>`--self`<br>`--scope <slug>` | After adding modules/routes/wiki or refreshing the L3 contract jump index. | Generates `.agents/repo_map.md` (auto-compressed `> 40` modules; `--scope` for full symbol view), `.agents/harness_map.md` (`<= 700` tokens), and auto-indexes `docs/wiki/index.md` (`--wiki`). | `0` |
| **`scaffold`** `--gate2b` / `--visual-audit` / `--backup` / `--cutover` `[dir]` | `--level l1\|ts\|l2\|go\|l3`<br>`--provider aws\|gcp\|generic`<br>`--force` | Gate 2B Day-0 foundations (`BOOTSTRAP_PATH` L2/L3), `--visual-audit` for L1/L3, DB backup/DR drill (`--backup`), or production cutover (`--cutover`). | `--gate2b`: TS L2 (`env` w/ prod TLS guards, recursive ALS `logger`, `telemetry`, `app-error`, `pg-error`, `wrappers`, `auth/context`, `security-headers`, `hooks.server`, `/healthz`, `resilience`, `shutdown`, `flags`, engine-adapted `0000_audit_logs*.sql`, `scripts/visual-audit.ts`, `tests/perf/smoke.k6.js`), Go L3, or L1 `visual-audit.ts`. `--backup`: `scripts/db-backup-verify.ts`, `.github/workflows/db-restore-drill.yml`, and `.harness/memory/prod-readiness.json`. `--cutover`: GitHub branch protection script, escalation workflow, `staging-verify.yml`, `scripts/cloud-verify.ts`, and `docs/PRODUCTION_CUTOVER.md`. | `0` |
| **`ci-watch`** `[dir]` | `--workflow <name>`<br>`--run-id <id>`<br>`--branch <name>`<br>`--wait` `--no-lesson` | After pushing commits/PRs while `gate_ci_first_run: pending`, or monitoring CI/staging/DR runs. | Watches GitHub Actions runs via `gh`, downloads/sanitizes logs into `.agents/ci-feedback.json` (untrusted-data tagged), classifies failure, records HITL lesson JSON, and marks `gate_ci_first_run: passed` on green. | `0` |
| **`kickoff`** `[dir]` | `--level l1\|l2\|l3`<br>`--write` `--force` | Day-0 guided discovery interview & step-by-step plan generation. | Prints or regenerates editable `.harness/kickoff/KICKOFF.md` tailored to L1/L2/L3 (business brief, stack-neutral information flows, future roadmap horizon, mandatory Mermaid flow approval gate, and `docs/IMPLEMENTATION_PLAN.md`). | `0` |
| **`doctor`** `[dir]` | `--strict` | Phase 0 preflight & CI environment diagnostics. | Validates Bun, Git, `ast-grep`, active linter (`biome` XOR `vp`/`vite-plus`), `lefthook`, `gitleaks`, Docker, Go/`golangci-lint` (L3), `.env` vs `.env.example` parity, strict `tsconfig.json`/linter config, prerelease deps, and `bun outdated` major freshness. | `0` |
| **`skill-audit`** `[dir]` | `--path <path>`<br>`--approve <slug>`<br>`--status approved\|adapted\|quarantined` | Whenever installing or updating an external skill under `.agents/skills/`. | Pre-scans skills for prompt injection, `curl\|sh`, `eval`, `--no-verify`, governance tampering, friction (`npm`/`db:push`), bundled scripts & SHA-256 drift; writes preserved `.harness/memory/skills/<slug>.adapter.md` on `--approve`. | `0` |
| **`sbom`** `[dir]` | `--out <path>` | Pre-Prod Gate & CI compliance artifacts. | Generates an offline CycloneDX 1.5 JSON SBOM (default `.agents/sbom.cdx.json`) from `bun.lock` / `package.json` with zero network calls. | `0` |
| **`learn`** `[dir]` | `--prune` | Sprint/quarterly memory hygiene & rule promotion. | Aggregates `.harness/memory/lessons/*.json` & `lessons.jsonl`, surfaces `count >= 2` promotion candidates, warns on oversized scoped rules, and archives promoted lessons (`--prune`). | `0` |
| **`--version` / `--help`** | `-v`, `-h` | CLI inspection. | Prints installed version or full command usage. | `0` |

### Everyday Recipes

```bash
# Day-0 Greenfield — 1-command interactive setup (always latest; pin via #v1.3.0 when needed)
bunx github:alan-vidal/dev-harness init

# Non-interactive CI / scripted setup (L1, L2, or L3 + optional Gate 2B scaffold)
bunx github:alan-vidal/dev-harness init --level l2 --ides none --scaffold --yes

# Add, switch, or remove IDE shims anytime after install (interactive menu or explicit list)
bunx github:alan-vidal/dev-harness ides
bunx github:alan-vidal/dev-harness ides claude,cursor

# Day-2 Fast Loop & Scoped Navigation (>40 modules)
bunx github:alan-vidal/dev-harness map --scope billing
bunx github:alan-vidal/dev-harness check --arch --changed
bunx github:alan-vidal/dev-harness verify-diff --agent SA_BUILDER --modules billing,invoicing

# Brownfield Legacy Adoption (snapshot legacy arch + ast-grep baseline, block only new debt)
bunx github:alan-vidal/dev-harness check --arch --snapshot-debt
git add .harness/debt-budget.json && git commit -m "chore(harness): lock legacy debt ratchet baseline"

# P0 Production Incident Escalation (audited in .harness/memory/escalations/INC-911.json)
bunx github:alan-vidal/dev-harness verify-diff --agent SA_BUILDER --approved-escalation INC-911 --reason "P0 auth hotfix"

# Audit a newly installed external skill (0 tokens) -> run SA_SKILL_AUDITOR -> approve/adapt with SHA-256 pin
bunx github:alan-vidal/dev-harness skill-audit
bunx github:alan-vidal/dev-harness skill-audit --approve <skill-slug> --status adapted

# Pre-Prod / CI Gate (Architecture + 31 AST rule files / 55 rules + Licenses + CycloneDX SBOM)
bunx github:alan-vidal/dev-harness check --arch --strict --licenses
bunx github:alan-vidal/dev-harness sbom --out .agents/sbom.cdx.json
```

---

## Measured Token Economics & Map Routing

> [!NOTE]
> **Methodology:** Measured directly on `template/` (`v1.2.1`) using the CLI's deterministic estimator `Math.ceil(chars / 4)` (`~4 chars/token`). Full unfiltered `template/` contains **60 files (`~32,846` tokens)**; core governance docs alone total `~29,571` tokens (`AGENT.md` + `STACK.md` + `ARCHITECTURE.md` = `10,520` tokens).

| Context Profile / Execution Lane | What Is Loaded | Measured Tokens | Savings vs. Full Template (`32,846`) |
| :--- | :--- | :---: | :---: |
| **Cold-Start (L1 Minimal)** | Slim `AGENTS.md` + `AGENT_STATE.md` | **`519`** *(ceiling `<= 1,000`)* | **-98.4%** |
| **Cold-Start (L2 / L3 Full)** | `AGENTS.md` (`1,256`) + `AGENT_STATE.md` (`514`) | **`1,770`** *(ceiling `<= 2,000`)* | **-94.6%** |
| **Surgical Rule Jump (L3 Map)** | `.agents/harness_map.md` (`689`) + 1 targeted contract section (`~220`) | **`~909`** *(vs. `10,520` full contracts)* | **-91.4%** *(vs. 3 core contracts)* |
| **`INCIDENT_PATH` (P0 Hotfix)** | Cold-start + blast radius / rollback note | **`~1,990`** | **-93.9%** |
| **`FAST_PATH` (Single-Layer Fix)** | Cold-start + `harness_map.md` + 1 scoped rule (`134–291`) + 1 section | **`~2,949`** | **-91.0%** |
| **`REFACTOR_PATH` (Debt / Split)** | Cold-start + `harness_map.md` + `domain.md` + compact `repo_map.md` | **`~2,993`** | **-90.9%** |
| **`MODULE_PATH` (Feature / Module)** | Cold-start + `AGENT.md` + `SA_BUILDER.md` + `harness_map.md` + scoped rule + 2 sections + `repo_map.md` | **`~8,656`** | **-73.6%** |
| **`BOOTSTRAP_PATH` (Day-0 Gates 1–3)** | Foundational contracts read once + `scaffold --gate2b` (`0` LLM tokens) | **`~17,837`** | **-45.7%** |
| **Deterministic CLI & AST Gates** | `check --arch --strict --licenses`, 31 `ast-grep` rule files (55 rules), `verify-diff`, `doctor`, `map`, `sbom`, `learn`, `scaffold`, `ci-watch`, `lefthook`, `gitleaks` | **`0`** | **100%** |

### When to Read Cold-Start vs. `.agents/repo_map.md` vs. `.agents/harness_map.md`

| Artifact | Load Timing | USE When... | SKIP When... |
| :--- | :--- | :--- | :--- |
| **Cold-Start (`AGENTS.md` + `AGENT_STATE.md` + `.agents/handoff.md`)** | Always at session start | Selecting the execution lane, checking `stack_level` / `toolchain_profile` / gates, or resuming a local checkpoint. | Never skip at session start. |
| **`.agents/repo_map.md`** (`dev-harness map` / `--scope <slug>`) | L3 on-demand | Exploring business modules, server/client facades (`index.ts`/`client.ts`), cross-module DAG edges, or HTTP/UI routes. | Checking governance rules, sub-agent write permissions, or contract line ranges. |
| **`.agents/harness_map.md`** (`dev-harness map --harness`) | L3 on-demand (`<= 700` tokens) | Jumping to exact `Start-End` contract lines in `FAST_PATH`/`MODULE_PATH`, triaging active `ast-grep` rules & SA permissions before editing, or auditing `dev-harness` itself (`--self`). | Cold-start, `BOOTSTRAP_PATH` Gates 1–3 (read foundational contracts in full once), exploring business modules, or when exact file+lines are already known. |

---

## Technology Stack by Level & Changing Technologies

### Official Stack Matrix (`template/.harness/contracts/STACK.md`)

| Dimension | Level 1: Static / Landing | Level 2: SaaS / Web App | Level 3: High Concurrency / AI |
| :--- | :--- | :--- | :--- |
| **Architecture** | Minimal Astro (`--template minimal`) | 11-Layer Modular Monolith / Compact CRUD | Go Modular Monolith + SvelteKit/Astro |
| **Runtime & Lang** | Strict TS + **Bun** | Strict TS + **Bun** | **Go** (Backend) + Strict TS + **Bun** (Frontend) |
| **Framework** | Astro (+ optional Svelte 5) | SvelteKit (Svelte 5 Runes) | Go (`net/http` or Chi) + SvelteKit / Astro |
| **Validation & i18n** | Zod / Native Astro `i18n` | Zod / Paraglide JS | Zod (FE) + Go structs / localizable error codes |
| **Database & Access** | Optional (`Bun.sql`) | PostgreSQL + Drizzle ORM + Kit | PostgreSQL + `sqlc` + `pgx` |
| **Quality & AST** | Biome or `vp` + 14 `ast-grep` rule files | Biome or `vp` + `bun test` + 31 `ast-grep` rule files (55 rules) | `golangci-lint` + `go test -race` + Biome + 31 `ast-grep` rule files (7 Go files) |
| **Cache & Proxy (OSI)** | Hosting edge / Caddy (`Apache-2.0`) | Opt-in **Valkey** (`BSD-3-Clause`) / Memcached via `CachePort` | **Valkey** + Varnish / NGINX OSS (`BSD-2-Clause`) / PG Read Replicas |

### Mutually Exclusive Toolchain Profiles (XOR for L1 & L2)

| Capability | `"bun-biome"` *(Default)* | `"vite-plus"` *(Opt-in L1/L2 — zero `biome.json`)* |
| :--- | :--- | :--- |
| **Runtime & Deps** | Bun (`bun install`, `bunx`, `oven/bun`) | Bun (`bun install`, `bunx`, `oven/bun`) |
| **Dev & Build** | `bun run dev` / `bun run build` | `bunx vp dev` / `bunx vp build` (`vite.config.ts`) |
| **Lint & Format** | `bunx biome check .` (`biome.json`) | `bunx vp lint` (Oxlint) + `bunx vp fmt --check` (Oxfmt) |
| **Unit Tests** | `bun run test:unit` (`bun test`) | `bunx vp test run` (Vitest) |
| **Harness Checks** | `dev-harness check --arch --strict` + `ast-grep` + Playwright | Identical (toolchain-agnostic) |

### How to Adapt or Swap Technologies Without Breaking Governance

> [!IMPORTANT]
> Never edit `.harness/contracts/STACK.md` directly — it is SHA-256 locked by `.harness/manifest.lock.json` and overwritten on `dev-harness update`. Use the 3 sanctioned paths below instead.

1. **Switch Toolchain Profile (`bun-biome` <-> `vite-plus`):**
   - Set `toolchain_profile: "vite-plus"` (or `"bun-biome"`) in `.harness/AGENT_STATE.md`.
   - Enforce the XOR rule: remove `biome.json` when using `vite-plus` (and declare `vite-plus` + `vite.config.ts`).
   - Run `dev-harness doctor --strict` to confirm zero dual-linter conflicts.
2. **Swap or Introduce a Library (Bun-First 3-Step Hierarchy):**
   - **Priority 1 — Native Bun API:** Check `Bun.sql`, `bun:sqlite`, `Bun.password`, `Bun.CryptoHasher`, `Bun.Cookie`, `Bun.file`, `bun:test` first (`0` dependencies).
   - **Priority 2 — Mature Package:** Compare at least **2 mature Bun-compatible alternatives** with the team before installing.
   - **Priority 3 — Governed Exception:** Document any stack exception in `./docs/STACK_ADJUSTMENT.md` (exempted rule, replacement, exact scope, CI impact, and mandatory `sunset_date: "YYYY-MM-DD"` verified by `dev-harness check`).
3. **Scale Levels (`L1 -> L2 -> L3`) & OSI License Guardrail:**
   - Upgrade **L1 -> L2** when adding auth/RBAC, evolving PostgreSQL migrations, or Docker packaging (`dev-harness update --level full` + `scaffold --gate2b`).
   - Upgrade **L2 -> L3** when high concurrency or CPU/AI workloads saturate the JS event loop (`scaffold --gate2b --level go` + `internal/modules/`).
   - For caching/proxying, default to **OSI-approved permissive engines** (**Valkey**, **Memcached**, **Varnish**, **NGINX OSS**, **Caddy**) — `dev-harness check --licenses` blocks non-OSI/copyleft transitive packages (`GPL`, `AGPL`, `SSPL`, `BSL`, `RSAL`).

---

## Where It Shines, Safe Upgrades & Local Development

### Applicability & Honest Boundaries

| Zone | Best Fit | Notes |
| :--- | :--- | :--- |
| **Green Zone** *(Shines out of the box)* | **L1 Astro** (48 h–6 m, 1–4 devs), **L2 SvelteKit/Bun** greenfield, regulated multi-tenant/`i18n`, or mature suites (`1–100+` modules, `1–12` devs), **Brownfield TS repos** (via `.harness/debt-budget.json`), and **L3 Go + SvelteKit/Astro + AI**. | Sub-`135 ms` CLI checks, `0` merge conflicts in append-by-file memory, and 31 TS/Go/CSS/HTML `ast-grep` rule files (55 rules). |
| **Yellow Zone** *(Pair with live staging tests)* | High sustained traffic (`> 2,500 req/s`) or strict regulatory compliance (HIPAA/GDPR/SOC2). | Static guards block N+1, global mutable caches, unsigned webhooks, unscoped tenant queries, and naked Go HTTP/goroutines; enforce the `Pre-Production Hardening Gate` + `dev-harness check --db-policy --prod` (`.harness/memory/prod-readiness.json`) requiring CodeQL/Semgrep taint analysis, OWASP ZAP in staging, live per-endpoint RLS/IDOR tests, `k6`/`pgbench`, `go test -race ./...`, and periodic isolated restore drills. |
| **Out of Scope** | Non-Bun runtimes (`npm`/`yarn`/`pnpm`-only repos) or non-JS/TS/Go backends (Python, Java/Spring, Rust, multi-repo service meshes). | Contracts and AST rules are purpose-built for the Bun + TS/Svelte/Astro + Go stack. |

### Safe Upgrades & Rollbacks (`dev-harness update`)

- **Immutable pinning:** `update` always targets an immutable SemVer tag or commit SHA (`--ref v1.3.0`); floating branch refs are rejected, and installed `lefthook.yml`/CI workflows automatically pin the exact installed version even when `init` is run without `#vX.Y.Z`.
- **Zero destructive overwrites:** Never overwrites `DESIGN.md`, `docs/`, `AGENT_STATE.md`, `.harness/memory/**`, `lefthook.yml`, or CI workflows; backs up any locally edited governance file to `.agents/harness-backups/<timestamp>/` before refreshing.
- **Clean lifecycle:** Supports `--dry-run`, automatic cleanup of orphaned/deprecated governance files, version-pin synchronization in hooks/CI, and reversible removal via `dev-harness uninstall [--dry-run]`.

### Developing `dev-harness` Locally

```bash
bun install --frozen-lockfile
bun run lint && bun run typecheck && bun run knip && bun test --coverage && bun run check:template
```

- **Release History:** [CHANGELOG.md](./CHANGELOG.md)
- **Contributing Guide:** [CONTRIBUTING.md](./CONTRIBUTING.md)
- **Security Policy:** [SECURITY.md](./SECURITY.md)
- **License:** [MIT](./LICENSE)
