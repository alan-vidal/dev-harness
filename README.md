<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./.github/assets/banner-light.svg" />
  <img src="./.github/assets/banner-dark.svg" alt="dev-harness — Deterministic engineering governance and AI orchestration on Bun" width="100%" />
</picture>

**Deterministic engineering governance, 5-lane AI orchestration, and zero-token verification built on Bun.**

[![Version](https://img.shields.io/github/v/release/alan-vidal/dev-harness?style=flat-square&label=version&color=0f766e)](https://github.com/alan-vidal/dev-harness/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/alan-vidal/dev-harness/ci.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white)](https://github.com/alan-vidal/dev-harness/actions/workflows/ci.yml)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun_%3E%3D1.0-14151a?style=flat-square&logo=bun&logoColor=f9f1e1)](https://bun.sh)
[![TypeScript: Strict](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.json)
[![ast-grep: 55 rules](https://img.shields.io/badge/ast--grep-55_rules-0f766e?style=flat-square)](./template/.harness/rules)
[![License: MIT](https://img.shields.io/badge/license-MIT-475569?style=flat-square)](./LICENSE)

[Why Use It](#why-use-dev-harness) · [How It Works](#how-it-works) · [Daily Workflow](#daily-workflow) · [Quick Start](#quick-start) · [Commands](#command-reference) · [Harness Map](#harness-map)

</div>

`dev-harness` is a Bun-exclusive engineering governance CLI and template harness that turns AI coding agents into disciplined, verifiable collaborators. Instead of relying on prompt discipline alone, it pairs lightweight preventive contracts with fast local and CI sensors that catch architectural drift, security regressions, and supply-chain risks at zero LLM token cost—while keeping humans in control of high-impact changes.

---

## Why Use dev-harness

Teams adopt `dev-harness` to get **architectural consistency** across L1 (Astro), L2 (SvelteKit + Bun + SQL), and L3 (Go + Frontend) codebases, **closed-loop agent self-correction** before code reaches review, **low cold-start context overhead**, and **zero-conflict team memory** across parallel PRs.

| Pillar | What Ships in v1.6.0 | Practical Benefit |
| :--- | :--- | :--- |
| **Preventive Guides** | Thin `AGENTS.md` 5-lane router (`<= 60` lines), slim L1 orchestrator, **7 SSOT contracts** (incl. `DATABASE_BACKUP.md`), decoupled `.harness/ecosystem.json`, **7 sub-agent prompts** (incl. on-demand `SA_SKILL_AUDITOR`), level-specific `kickoff` prompts, optional IDE shims (`ides`), and L3 on-demand maps (`.agents/repo_map.md` & `.agents/harness_map.md`). | Agents load only the rules relevant to the task instead of dumping the entire handbook into context. |
| **Automatic Sensors** | **31 `ast-grep` rule files (55 rules)** across TS/Go/CSS/HTML/Astro, SHA-256 `.harness/manifest.lock.json`, semantic `package.json` diffing & `verify-diff`, `skill-audit`, `doctor --strict --offline`, `sbom` (offline CycloneDX 1.5), OSS license blocking, DB/prod policy checks (`--db-policy --prod`), brownfield `.harness/debt-budget.json` ratchet, `lefthook.yml`, and `gitleaks`. | Catches boundary violations, XSS/SQLi/command injection, bad licenses, and secret leaks in milliseconds with `0` LLM tokens. |
| **Human Gates & Security** | `.github/CODEOWNERS` control-plane protection, monotonic `AGENT_STATE.md` posture gate, scoped `--approved-escalation <scope>:<TICKET>` audit records in `.harness/memory/escalations/`, un-ratcheted security blockers, SHA-40 pinned GitHub Actions, and `scaffold --cutover` branch-protection & DR workflows. | Agents can iterate freely inside safe boundaries, while security-critical, schema, and governance edits always require explicit human approval. |

---

## How It Works

Every task flows through one deterministic loop—from lightweight guidance to zero-token verification and human approval on sensitive changes.

```mermaid
flowchart TD
  A["1. Preventive Guides<br/>AGENTS.md · Contracts · L3 Maps"] --> B["2. AI Agent Execution<br/>5-Lane Triage · Scoped Sub-Agents"]
  B --> C["3. Automatic Sensors<br/>check · 55 ast-grep · verify-diff"]
  C --> D{"Sensors Pass?"}
  D -->|"Fail"| E["Self-Correction Loop<br/>Fix · Re-run · Log Lesson"]
  E --> B
  D -->|"Pass"| F{"High-Impact Change?"}
  F -->|"Yes"| G["4. Human Gate<br/>CODEOWNERS · Escalation Audit"]
  F -->|"No"| H["5. CI & Integration<br/>SBOM · SAST · Merge"]
  G --> H
```

- **Preventive Guides:** At session start, the agent reads a compact router (`AGENTS.md` + `AGENT_STATE.md`) and lazily loads only the contracts, scoped rules, or map entries required for the task.
- **AI Agent Execution:** The task is classified into one of five risk lanes (`FAST_PATH`, `INCIDENT_PATH`, `REFACTOR_PATH`, `MODULE_PATH`, or `BOOTSTRAP_PATH`) so small fixes stay fast and new modules follow full specs.
- **Automatic Sensors:** Local hooks and CLI checks validate architecture boundaries, 55 AST rules, write-scope permissions, dependencies, and secrets deterministically before review.
- **Self-Correction Loop:** If any sensor fails, the agent fixes the issue locally, re-runs verification, and records recurring patterns as append-by-file lessons (`.harness/memory/lessons/`).
- **Human Gate & Integration:** Changes touching governance, CI, auth, migrations, or dependencies require maintainer review (`CODEOWNERS` or an audited escalation ticket) before CI completes SAST, SBOM, and merge checks.

---

## Daily Workflow

1. **Prepare the environment:** Install the harness in a project (`init`) or set up local hooks (`bun run hooks:install`) and confirm tooling health with `doctor`.
2. **Assign work to the AI agent:** The agent reads `AGENTS.md`, `.harness/AGENT_STATE.md`, and local `.agents/handoff.md`, then routes the task to the matching risk lane.
3. **Run the fast local loop:** During implementation, run fast checks (`check --arch --changed`, linter, typecheck, unit tests — or `bun run harness:check:fast` when maintaining `dev-harness` itself).
4. **Pass pre-commit and diff gates:** `lefthook` runs staged lint, typecheck, `gitleaks`, and governance/template checks on commit, enforces Conventional Commits, and `verify-diff` validates sub-agent write scopes and semantic `package.json` diffs.
5. **Open a Pull Request & pass human gates:** GitHub Actions runs full verification (tests with coverage, strict template/license checks, CycloneDX SBOM + OSV-Scanner, Semgrep SAST, `bun audit`, `gitleaks`); control-plane or sensitive edits require `CODEOWNERS` approval.
6. **Integrate & evolve memory:** Refresh maps (`map`), monitor CI runs (`ci-watch`), and periodically promote recurring lessons into zero-token rules (`learn`).

### Roles in the Workflow

| Role | What It Does | When It Acts |
| :--- | :--- | :--- |
| **Developer** | Defines intent, approves plans/PRs, reviews `CODEOWNERS` changes, and authorizes scoped escalations. | Task kickoff, architectural decisions, PR review, and P0/high-impact approvals. |
| **AI Agent** | Triages the task into a lane, implements changes within write permissions, self-corrects on sensor failures, and logs ADRs/lessons. | Active coding, refactoring, debugging, and local verification loops. |
| **Harness (Automated)** | Enforces contracts, 55 AST rules, SHA-256 integrity, write-scope diffs, license/DB policies, SBOM, and secret scans. | Pre-commit hooks, local CLI loops, and every push/PR in CI. |

---

## Quick Start

### Prerequisites

- **Bun** `>= 1.0.0` (required — `dev-harness` is Bun-exclusive; never use `npm`/`npx`/`yarn`/`pnpm`)
- **Git**
- **gitleaks** (recommended for local secret scanning in `lefthook.yml`)
- **GitHub CLI (`gh`)** *(optional — only needed for `ci-watch`)*

### Option A: Adopt `dev-harness` in Your Project

```bash
# 1. Interactive 1-command setup (chooses L1/L2/L3, DB engine, optional IDE shims, runs map + doctor)
bunx github:alan-vidal/dev-harness init

# Non-interactive example (L2 + Gate 2B foundations, no extra IDE shims)
bunx github:alan-vidal/dev-harness init --level l2 --ides none --scaffold --yes

# 2. Verify everything is healthy
bunx github:alan-vidal/dev-harness doctor --strict
bunx github:alan-vidal/dev-harness check --arch --strict
```

> **IDE compatibility:** `AGENTS.md` works out of the box with any agent. Add, switch, or remove optional shims (`CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/dev-harness.mdc`, `.windsurfrules`) anytime with `bunx github:alan-vidal/dev-harness ides`.

### Option B: Develop & Verify `dev-harness` Locally

```bash
bun install --frozen-lockfile
bun run hooks:install       # installs lefthook pre-commit & commit-msg hooks
bun run harness:check:fast  # fast inner loop (lint + typecheck + template check)
bun run harness:check       # full Definition of Done gate
```

---

## Command Reference

All CLI commands below are verified directly against [bin/cli.ts](./bin/cli.ts) and run at `0` LLM tokens via `bunx github:alan-vidal/dev-harness <command>` (or `bun bin/cli.ts <command>` inside this repo).

### Setup & Lifecycle (CLI)

| Command | What It Does | When to Use |
| :--- | :--- | :--- |
| `init` / `install` `[dir]` | Interactive setup wizard (or scripted via `--level l1\|l2\|l3\|full`, `--db`, `--ides`, `--codeowner`, `--scaffold`, `--yes`); writes `.harness/manifest.lock.json` and runs `map` + `doctor`. | Day-0 setup in a greenfield or legacy repository. |
| `ides` `[dir]` `[list\|all\|none]` | Adds, switches, or removes optional IDE shims (`claude`, `gemini`, `copilot`, `cursor`, `windsurf`) and updates SHA-256 lockfile hashes. | Anytime you want to change supported AI IDEs after install. |
| `kickoff` `[dir]` | Prints or regenerates the editable, level-specific `.harness/kickoff/KICKOFF.md` discovery interview prompt (`--level l1\|l2\|l3`, `--write`, `--force`). | Starting a new project or major redesign before writing code. |
| `scaffold` `[dir]` | Generates Day-0 foundations (`--gate2b --level l1\|ts\|go`), visual audit (`--visual-audit`), backup/DR drills (`--backup`), or production cutover runbooks & GitHub protection scripts (`--cutover --provider aws\|gcp\|generic`). | Bootstrapping L1/L2/L3 infrastructure, backup verification, or production readiness. |
| `update` `[dir]` | Safely upgrades governance templates from a pinned `--ref <tag\|sha>` (or `--local`), backs up customized files, syncs hook/CI pins, and prunes orphans (`--dry-run` supported). | Upgrading a target repo to a newer `dev-harness` release. |
| `uninstall` `[dir]` | Removes tracked harness files listed in `.harness/manifest.lock.json` (`--dry-run`; preserves `.harness/memory/` unless `--include-memory`). | Cleanly removing `dev-harness` from a repository. |

### Daily Development & Navigation (CLI)

| Command | What It Does | When to Use |
| :--- | :--- | :--- |
| `map` `[dir]` | Generates `.agents/repo_map.md` (auto-compressed `> 40` modules; `--scope <slug>`), `.agents/harness_map.md` (`--harness`, `--self`), and indexes `docs/wiki/index.md` (`--wiki`). | After adding modules, routes, wiki pages, or refreshing contract jump maps. |
| `doctor` `[dir]` | Checks Bun, Git, `ast-grep`, linter (`biome` XOR `vite-plus`), `lefthook`, `gitleaks`, Go tools, `tsconfig.json`/linter strictness, `.env` parity, and dependency freshness (`--strict`, `--offline`). | Session preflight, onboarding, or CI environment checks. |
| `ci-watch` `[dir]` | Watches GitHub Actions runs via `gh` (`--workflow`, `--run-id`, `--branch`, `--wait`), sanitizes logs into `.agents/ci-feedback.json`, and records failure lessons (`--no-lesson` to skip). | After pushing commits/PRs or verifying first CI/DR runs. |
| `learn` `[dir]` | Aggregates `.harness/memory/lessons/` to surface recurring patterns (`count >= 2`) for rule promotion and archives promoted lessons (`--prune`). | Sprint hygiene and converting repeated fixes into zero-token rules. |

### Verification, Security & Compliance (CLI)

| Command | What It Does | When to Use |
| :--- | :--- | :--- |
| `check` `[dir]` | Validates SHA-256 lockfile, token budgets, architecture boundaries, 31 `ast-grep` rule files (55 rules), debt ratchet (`--snapshot-debt`), OSS licenses (`--licenses`), DB policy (`--db-policy`), and prod attestation (`--prod`). Supports `--arch`, `--strict`, `--changed`. | Pre-commit (`--changed`), PR/CI (`--arch --strict --licenses`), and pre-prod cutover (`--db-policy --prod`). |
| `verify-diff` `[dir]` | Enforces sub-agent write scopes (`--agent <ID>` or `--pr-gate`), semantic `package.json` diffing, destructive SQL/auth guards, and writes escalation audits (`--approved-escalation <scope>:<TICKET> --reason "..."`). | Before sub-agent handoff, PR CI gates, module splits, or P0 hotfixes. |
| `skill-audit` `[dir]` | Scans external skills under `.agents/skills/` for prompt injection, dangerous commands, and contract friction; manages SHA-256 adapters (`--approve <slug> --status approved\|adapted\|quarantined`). | Whenever installing or updating an external AI skill. |
| `sbom` `[dir]` | Generates an offline CycloneDX 1.5 JSON SBOM (`--out <path>`, default `.agents/sbom.cdx.json`) from `bun.lock` / `package.json` with zero network calls. | CI supply-chain scanning (OSV-Scanner) and release compliance. |

### Meta-Repo Scripts (`package.json`)

| Command | What It Does | When to Use |
| :--- | :--- | :--- |
| `bun run harness:check:fast` | Runs `lint` (Biome) + `typecheck` (`tsc --noEmit`) + `check:template` (`check template --arch --strict`). | Fast inner loop during local edits to `dev-harness`. |
| `bun run harness:check` | Full Definition of Done: `lint`, `typecheck`, `knip`, `check:governance`, `bun test --coverage`, and `check template --arch --strict --licenses`. | Before opening a PR or cutting a release. |
| `bun run hooks:install` | Installs Git `pre-commit` and `commit-msg` hooks from [lefthook.yml](./lefthook.yml). | Once after cloning the repository. |
| `bun run check:governance` | Runs [scripts/check-root-governance.ts](./scripts/check-root-governance.ts) (enforces `<= 500 LOC` per CLI file, SHA-40 pinned Actions, ASCII-only comments). | After editing `bin/`, `scripts/`, or `.github/workflows/`. |
| `bun run check:template` | Runs `bun bin/cli.ts check template --arch --strict` against the bundled `template/`. | After editing any file under `template/`. |
| `bun run lint` / `typecheck` / `knip` / `test` | Runs Biome check, strict TypeScript typecheck, unused export detection (`knip`), or the Bun test suite (`bun test --coverage`). | Targeted debugging of a single check. |

### Practical Recipes

```bash
# Fast Day-2 loop on changed files only
bunx github:alan-vidal/dev-harness check --arch --changed
bunx github:alan-vidal/dev-harness verify-diff --agent SA_BUILDER --modules billing

# Brownfield adoption: lock existing legacy debt and block only new regressions
bunx github:alan-vidal/dev-harness check --arch --snapshot-debt
git add .harness/debt-budget.json && git commit -m "chore(harness): lock debt baseline"

# Full pre-PR / CI security & compliance gate
bunx github:alan-vidal/dev-harness check --arch --strict --licenses --db-policy
bunx github:alan-vidal/dev-harness sbom --out .agents/sbom.cdx.json

# Audited P0 escalation (writes .harness/memory/escalations/INC-911.json)
bunx github:alan-vidal/dev-harness verify-diff --agent SA_BUILDER --approved-escalation sensitive:INC-911 --reason "P0 auth hotfix"
```

---

## Harness Map

```text
dev-harness/
├── AGENTS.md                        # Meta-repo agent entry point & invariants (<= 60 lines)
├── bin/
│   ├── cli.ts                       # Bun-exclusive CLI dispatcher (<= 500 LOC)
│   └── lib/                         # Scanners, lifecycle, scaffolders, AST/DB/supply-chain checks
├── template/                        # Distributable harness copied into target projects
│   ├── manifest.json                # SSOT file list for full & L1 installs
│   ├── AGENTS.md                    # Target project 5-lane router (<= 60 lines)
│   └── .harness/                    # AGENT.md, 7 contracts, 7 prompts, 31 AST rules, memory/
├── scripts/
│   └── check-root-governance.ts     # Enforces LOC <= 500, SHA-40 Actions, ASCII comments
├── tests/                           # 27 unit, CLI, security & meta-verification test suites
├── lefthook.yml                     # Local pre-commit (lint, typecheck, gitleaks, governance) & commit-msg
└── .github/
    ├── CODEOWNERS                   # Human review gate for control-plane & toolchain files
    └── workflows/                   # SHA-40 pinned CI (ci.yml), release & weekly ecosystem canary
```

---

## Evolving the Harness

Changes to `dev-harness` itself follow strict meta-repo invariants: keep `bin/cli.ts` and `bin/lib/*.ts` at `<= 500 LOC`, update [template/manifest.json](./template/manifest.json) whenever files are added or removed in `template/`, pin every external GitHub Action to a 40-char commit SHA, and cover every rule in `template/.harness/rules/*.yml` with real `@ast-grep/cli` tests in `tests/`. Always run `bun run harness:check` before opening a PR; modifications to `.github/`, `bin/`, `scripts/`, `template/`, `AGENTS.md`, and toolchain configs require maintainer approval under [.github/CODEOWNERS](./.github/CODEOWNERS).

For full contributor rules, release history, and vulnerability reporting, see [AGENTS.md](./AGENTS.md), [CONTRIBUTING.md](./CONTRIBUTING.md), [CHANGELOG.md](./CHANGELOG.md), [SECURITY.md](./SECURITY.md), and [LICENSE](./LICENSE).
