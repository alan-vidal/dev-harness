# `dev-harness`

**Multi-agent governance system, SSOT contracts, and orchestration for AI-assisted web and application development with Bun.**

`dev-harness` standardizes how coding agents (Claude Code, Cursor, Gemini CLI, Windsurf, OpenCode, and others) plan, design, build, and verify web applications. It combines a **lightweight root router (`AGENTS.md`)**, **immutable governance contracts (`.harness/`)**, **human approval gates (Gates 1–3)**, and **isolated sub-agents with disjoint write permissions**—preventing root-directory clutter, over-engineering, generic UI (*AI slop*), false-positive tests, and architectural drift.

---

## Guiding principles

1. **Zero root clutter and clean separation of ownership:** Only `AGENTS.md` (thin entry point) and `DESIGN.md` (project visual invariants entry point) live at the project root. Project-owned documents live in `docs/`, the updatable governance engine lives in `.harness/` (tracked in Git), and ephemeral reports/screenshots live in `.agents/` (gitignored).
2. **Single Source of Truth (SSOT) and immutability:** No agent or skill may modify `./DESIGN.md` (once approved) or `./.harness/**` (only the Orchestrator writes `./.harness/AGENT_STATE.md`). Document project-specific exceptions separately in `./docs/STACK_ADJUSTMENT.md` or `./docs/DESIGN_BRIEF.md` after human authorization.
3. **Bun-exclusive runtime & Bun-First policy:** Run all execution, package management, testing, and skill installation exclusively with **`bun`** and **`bunx`**. Never use `npm`, `npx`, `yarn`, or `pnpm`.
4. **Cold-start token economy (`FAST_PATH` vs. `FULL_HARNESS`):** Root `./AGENTS.md` classifies requests upfront so bounded changes (`FAST_PATH`) read only `./.harness/AGENT_STATE.md` and the single affected contract without loading full Phases 0–5, while new features/modules/views route to `./.harness/AGENT.md` (`FULL_HARNESS`).
5. **Modular monolith and stack levels:**
   - **Level 1 (Landing / Static):** Omit DDD topology and apply Astro's minimal native structure: Astro (`minimal`) + strict TypeScript + Tailwind CSS + Bun.
   - **Level 2 (SaaS / Web App):** Structure isolated domains (`modules/<domain>/`) immutably governed by `./.harness/contracts/ARCHITECTURE.md` with zero cross-module `JOIN` queries in application code: SvelteKit (Svelte 5 Runes) + Bun + Drizzle ORM + PostgreSQL + Docker.
   - **Level 3 (High Concurrency / AI):** Structure isolated domains (`modules/<domain>/`) immutably governed by `./.harness/contracts/ARCHITECTURE.md` with zero cross-module `JOIN` queries in application code: Go (`net/http` / Chi + `sqlc` + `pgx`) + SvelteKit/Astro via OpenAPI / ConnectRPC + PostgreSQL.
6. **Surgical execution, human-in-the-loop, and atomic versioning:**
   - Pause on unresolved ambiguity (`[ESCALATION_REQUIRED]`).
   - Confirm the hosting provider interactively before generating adapters or Dockerfiles.
   - Modify only lines strictly required by the task, pass local verification checks (`bunx biome check .`, typecheck, `bun test` / `go test -race`), and propose coherent atomic commits for human approval (`semantic-release`).

---

## Installation, updates, and integrity checks (`bunx`)

`dev-harness` runs as a zero-dependency Bun CLI directly from GitHub via `bunx`, leaving your project's `package.json` and `node_modules` completely clean.

### 1. Install in a new project

From the target project root, run:

```bash
bunx github:alan-vidal/dev-harness install
```

Copies `AGENTS.md`, `DESIGN.md`, `docs/PRD.md`, `.harness/AGENT.md`, `.harness/contracts/*`, and `.harness/prompts/*`, and initializes operational directories (`docs/specs/`, `.agents/design/`, `.agents/design-reports/`, `.agents/screenshots/`, `.agents/qa-reports/`).

### 2. Update the governance engine in an existing project

Sync the latest governance rules and sub-agent prompts from `main` without touching project-owned specs or state:

```bash
bunx github:alan-vidal/dev-harness update
```

| File category              | Behavior on `update`                                | Paths                                                                                                                                                   |
| :------------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Governance engine**      | **Overwritten** with the latest `main` copy.        | `AGENTS.md`, `.harness/AGENT.md`, `.harness/contracts/{STACK,ARCHITECTURE,DESIGN_CURATOR,PRD_MODULO}.md`, `.harness/prompts/SA*.md`                     |
| **Project anchors**        | **Preserved intact** (restored only if missing).    | `./DESIGN.md` (stays at root), `./docs/PRD.md`                                                                                                          |
| **Living state & specs**   | **Never touched or overwritten** on `update`.       | `./.harness/AGENT_STATE.md`, `./docs/DESIGN_BRIEF.md`, `./docs/STACK_ADJUSTMENT.md`, `./docs/specs/**`                                                  |

### 3. Validate harness integrity (`check`)

Run the deterministic, zero-token validator locally or in CI (exits `0` on pass, `1` on failure):

```bash
bunx github:alan-vidal/dev-harness check
```

Verifies that all required governance and project anchor files exist, parses YAML frontmatters across `AGENTS.md`, `DESIGN.md`, `docs/PRD.md`, `.harness/AGENT.md`, `.harness/contracts/*.md`, and `.harness/prompts/*.md` to confirm zero broken static file references, and audits `.gitignore` to ensure `.agents/` is ignored while `.harness/` remains tracked in Git.

### 4. Optional local alias

Add this alias to `~/.zshrc` or `~/.bashrc`:

```bash
alias dev-harness="bunx github:alan-vidal/dev-harness"
```

Then run `dev-harness install`, `dev-harness update`, and `dev-harness check` from any project directory.

---

## Deployed project topology and repository structure

### Deployed target project layout

```text
<project-root>/
├── AGENTS.md                        # [ROOT | GIT | OVERWRITTEN ON UPDATE] Thin entry point, triage & routing index
├── DESIGN.md                        # [ROOT | GIT | PRESERVED ON UPDATE] Project visual invariants (entry point)
├── docs/                            # [VISIBLE | GIT | PRESERVED ON UPDATE] Project-owned living documents
│   ├── PRD.md                       # Master functional requirements (SSOT)
│   ├── DESIGN_BRIEF.md              # Generated in Phase 3 (not pre-created as template)
│   ├── STACK_ADJUSTMENT.md          # Generated only on approved exception (not pre-created)
│   └── specs/                       # Module specs generated from PRD_MODULO.md
├── .harness/                        # [HIDDEN | GIT | ENGINE] Updatable governance engine
│   ├── AGENT.md                     # Full master orchestrator (Phases 0–5, Gates 1–3, veto rules)
│   ├── AGENT_STATE.md               # Persistent project state (generated at runtime; NEVER overwritten on update)
│   ├── contracts/
│   │   ├── STACK.md                 # Immutable contract for architecture, engineering, and CI/CD
│   │   ├── ARCHITECTURE.md          # Immutable modular monolith contract (Levels 2 and 3)
│   │   ├── DESIGN_CURATOR.md        # UX/UI curator, design skill slots, and brief rules
│   │   └── PRD_MODULO.md            # Mandatory 7-section template for modular specs
│   └── prompts/
│       ├── SA1_DESIGN.md            # Phase 3: Art Director (3 parallel lenses)
│       ├── SA2_DESIGN.md            # Phase 5A: Render Inspector (Playwright multi-viewport)
│       ├── SA3_DESIGN.md            # Phase 5B: Minimalist Pruning Auditor (distill / quieter)
│       └── SA_QA.md                 # Phase 5: Black-Box E2E Functional Verifier
└── .agents/                         # [HIDDEN | .gitignore] Ephemeral runtime artifacts & local skills
    ├── skills/
    ├── design/                      # proposal_{{LENS}}.md
    ├── design-reports/              # inspector_report.md
    ├── screenshots/
    └── qa-reports/
```

### `dev-harness` repository structure

```text
dev-harness/
├── .github/workflows/release.yml    # Publishes GitHub Releases on version tags (v*)
├── bin/cli.ts                       # Native Bun CLI (install, update, check)
├── template/                        # Exact template tree distributed to target projects
│   ├── AGENTS.md
│   ├── DESIGN.md
│   ├── docs/PRD.md
│   └── .harness/
│       ├── AGENT.md
│       ├── contracts/{STACK,ARCHITECTURE,DESIGN_CURATOR,PRD_MODULO}.md
│       └── prompts/{SA1_DESIGN,SA2_DESIGN,SA3_DESIGN,SA_QA}.md
├── CHANGELOG.md
├── package.json
└── README.md
```

> **Note on `.gitignore`:** Exclude `.agents/` in `.gitignore` (Section 6 of `.harness/contracts/STACK.md`) to keep temporary proposals, screenshots, and QA reports out of Git, and **never** ignore `.harness/` so the governance engine and `.harness/AGENT_STATE.md` stay versioned across your team and CI.

---

## Authority map and document boundaries

| Document                                     | Nature                | Exclusive domain of authority                                                     | Output artifact                             |
| :------------------------------------------- | :-------------------- | :-------------------------------------------------------------------------------- | :------------------------------------------ |
| **`./AGENTS.md`**                            | Root entry point      | Cold-start discovery, `FAST_PATH` / `FULL_HARNESS` triage, and routing index      | Routes to `./.harness/AGENT.md`             |
| **`./.harness/AGENT.md`**                    | Orchestrator          | Phases 0–5 sequence, Gates 1–3, sub-agent regulation, and veto power              | `./.harness/AGENT_STATE.md`                 |
| **`./docs/PRD.md`**                          | Master contract       | Product, business, scope, RBAC roles, languages, and *Given/When/Then* criteria   | `./docs/specs/<module>.md`                  |
| **`./.harness/contracts/PRD_MODULO.md`**     | Template              | Mandatory 7-section structure for modular specifications                          | `./docs/specs/<module>.md`                  |
| **`./.harness/contracts/STACK.md`**          | **Immutable**         | Architecture, Bun-only, hosting, `i18n`, Zod, SQL, technical skills, and CI/CD    | `./docs/STACK_ADJUSTMENT.md` *(exception)*  |
| **`./.harness/contracts/ARCHITECTURE.md`**   | **Immutable** (L2–L3) | Modular monolith topology, DDD boundaries, SQL isolation, and public facades      | None *(via `./docs/STACK_ADJUSTMENT.md`)*   |
| **`./DESIGN.md`**                            | **Immutable**         | Global brand invariants, contrast, accessibility, and visual prohibitions         | None *(read-only after approval)*           |
| **`./.harness/contracts/DESIGN_CURATOR.md`** | UX/UI curator         | Category routing, skill slots, and 5-section brief structure                      | `./docs/DESIGN_BRIEF.md`                    |
| **`./.harness/prompts/SA_QA.md`**            | QA verifier           | Black-box E2E tests with Playwright and anti-false-positive audit                 | `./.agents/qa-reports/<scope>_qa_report.md` |

---

## Execution flow (`FULL_HARNESS`: Phases 0 to 5)

When starting a new project, module, or view, `./AGENTS.md` routes execution to `./.harness/AGENT.md` across three mandatory gates:

1. **Phase 0: Triage and context**
   - Classify the request (`FAST_PATH` vs. `FULL_HARNESS`).
   - Read `./.harness/AGENT_STATE.md` and active contracts; verify `.gitignore` excludes `./.agents/` and keeps `./.harness/` tracked.
2. **Phase 1: Product gate (`./docs/PRD.md` / `./.harness/contracts/PRD_MODULO.md`)**
   - **Gate 1:** Freeze business scope, roles, and functional requirements. Delegate infrastructure and hosting provider selection to Gate 2.
3. **Phase 2: Architecture, hosting, `i18n`, and skills gate (`./.harness/contracts/STACK.md`)**
   - Define the stack level (`Level 1`, `Level 2`, or `Level 3`) and an `i18n` strategy with zero hardcoded copy.
   - **Hosting guardrail:** Confirm the hosting provider interactively with the user (Cloudflare Pages, Vercel, VPS/Coolify, Railway, Fly.io, etc.) before generating adapters, `Dockerfile`, or GitHub Actions.
   - Install authorized skills exclusively via `bunx skills add` (`allowlist-only-no-unverified-exec`).
   - **Gate 2:** Block progress until level, hosting, `i18n`, and skills are confirmed.
4. **Phase 3: Aesthetic direction gate (`./.harness/contracts/DESIGN_CURATOR.md` + `./.harness/prompts/SA1_DESIGN.md`)**
   - Resolve any gaps in `./DESIGN.md` and classify the surface (`persuade`, `experience`, `operate`, `read`, `commerce`).
   - Run **3 parallel instances of `./.harness/prompts/SA1_DESIGN.md`** (`Editorial`, `Structural`, `Material`) with `ui-ux-pro-max`. Each instance writes to `./.agents/design/proposal_{{LENS}}.md`.
   - Consolidate the winning proposal into **`./docs/DESIGN_BRIEF.md`** (5 normative sections).
   - **Gate 3:** Block final UI coding until `./DESIGN.md` is locked and `./docs/DESIGN_BRIEF.md` exists.
5. **Phase 4: Controlled implementation**
   - **Level 2 and Level 3:** Build strictly under `./.harness/contracts/ARCHITECTURE.md` (`modules/<domain>/`, bridge routes in `src/`, and primitives in `shared/`).
   - **Level 1:** Apply Astro's minimal native structure from `./.harness/contracts/STACK.md`.
   - **All levels:** Use a single composition skill (`SLOT_COMPOSITION`: `frontend-design` XOR `minimalist-ui` XOR `ui-taste`), keep diffs strictly scoped to the assigned module/bridges, and pass `bunx biome check .`, typecheck, and `bun test` / `go test -race` before handoff.
6. **Phase 5: Visual audit, functional QA, review, and commit**
   - **Phase 5A (`./.harness/prompts/SA2_DESIGN.md`):** Capture automated screenshots at `375px`, `768px`, and `1440px` (`./.agents/screenshots/`) and write quantitative metrics to `./.agents/design-reports/inspector_report.md`.
   - **Phase 5B (`./.harness/prompts/SA3_DESIGN.md`):** Prune 20%–35% of visual noise with `distill` (and dampen with `quieter` if `dampen_trigger: true`).
   - **Phase 5C (UI polish):** Refine micro-interactions and empty, loading, error, keyboard, and `prefers-reduced-motion` states with `emil-design-eng`.
   - **E2E verification (`./.harness/prompts/SA_QA.md`):** Run `bunx playwright test` in black-box mode under the anti-false-positive protocol.
   - **Technical audit and commit:** Audit architecture and SQL (`modern-web-guidance`, **`ARCHITECTURE.md` Checklist in Level 2–3**, `code-reviewer`), run unit tests, update `./.harness/AGENT_STATE.md`, and present atomic **Conventional Commits** for explicit user approval.

---

## Sub-agent topology and disjoint permissions

No pair of concurrent sub-agents shares write permissions on the same file, and no sub-agent may write to `./AGENTS.md`, `./DESIGN.md` (once approved), or `./.harness/**`:

| Sub-agent                         | Phase | Exclusive write permission                                                     | Restriction / isolation                                                       |
| :-------------------------------- | :---- | :----------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| **`Product Sub-Agent`**           | `1`   | `./docs/PRD.md` and `./docs/specs/**`                                          | Never touch `./DESIGN.md`, `./.harness/**`, or source code.                   |
| **`SA1 — Art Director`** *(3x)*   | `3`   | `./.agents/design/proposal_{{LENS}}.md`                                        | Read-only on code; never touch `./DESIGN.md` or `./docs/DESIGN_BRIEF.md`.     |
| **`Module Sub-Agent / Builder`**  | `4`   | `modules/<module>/`, bridge routes/layouts in `src/`, `shared/`, root configs  | Verified green handoff; never modify foreign modules or `./.harness/**`.      |
| **`SA2 — Render Inspector`**      | `5A`  | `./.agents/screenshots/**` and `./.agents/design-reports/inspector_report.md`  | Clean context; read-only on code and contracts.                               |
| **`SA3 — Pruning Auditor`**       | `5B`  | Target UI components in `./src/**` and `./modules/**`                          | Clean context; never edit reports, `./DESIGN.md`, or `./.harness/**`.         |
| **`SA_QA — Functional Verifier`** | `5`   | `./tests/e2e/**` and `./.agents/qa-reports/**`                                 | Strict black-box; never read or edit `src/`, `modules/`, or `./.harness/**`.  |
| **`Auditor / Reviewer`**          | `5`   | None *(Read-only)*                                                             | Audits architecture, parameterized SQL queries, and `git diff`.               |

---

## Unbreakable code conventions

- **Language and characters:** Write all identifiers (variables, functions, types, files) in **English**. Write all comments strictly in **English** using **standard ASCII** (no non-ASCII characters or emojis).
- **Security and data:** Use 100% parameterized SQL queries. Validate all TypeScript inputs exclusively with **Zod**. Store secrets strictly in `.env` with a documented `.env.example`.
- **Version control and versioning (`semantic-release`):** Record every agent change in Git using atomic commits scoped by responsibility (never mix UI files with database migrations), and obtain human authorization before every `git commit`. Automate application versioning via [`semantic-release`](https://github.com/semantic-release/semantic-release) (`fix:` → patch `v1.1.1`, `feat:` → minor `v1.2.0`, `feat!:` / `BREAKING CHANGE:` → major `v2.0.0`), automating both `CHANGELOG.md` updates and **GitHub Releases** publication on every version bump.
