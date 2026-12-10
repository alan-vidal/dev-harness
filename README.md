# `dev-harness`

**Multi-agent governance system, SSOT contracts, and orchestration for AI-assisted web and application development with Bun.**

`dev-harness` standardizes how coding agents (Claude Code, Cursor, Gemini CLI, Windsurf, OpenCode, and others) plan, design, build, and verify web applications. It uses **immutable contracts**, **human approval gates (Gates)**, and **isolated sub-agents with disjoint permissions**. These mechanisms prevent over-engineering, generic code (*AI slop*), false positives in tests, and architectural drift.

---

## Guiding principles

1. **Single Source of Truth (SSOT) and immutability:** No agent or skill may modify the governing engineering (`STACK.md`) or visual identity (`DESIGN.md`) contracts. Document project-specific exceptions separately in `STACK_ADJUSTMENT.md` or `DESIGN_BRIEF.md` after receiving human authorization.
2. **Bun-exclusive runtime:** Run all execution, package management, testing, and skill installation exclusively with **`bun`** and **`bunx`**. Never use `npm`, `npx`, `yarn`, or `pnpm`.
3. **Anti-over-engineering triage (`FAST_PATH` vs. `FULL_HARNESS`):** Before launching sub-agents, the Orchestrator (`AGENT.md`) classifies each request. Bounded changes take the fast lane (`FAST_PATH`). New projects, modules, or views execute the full cycle (`FULL_HARNESS`).
4. **Modular monolith and stack levels:**
   - **Level 1 (Landing / Static):** Omit DDD topology and apply Astro's minimal native structure: Astro (`minimal`) + strict TypeScript + Tailwind CSS + Bun.
   - **Level 2 (SaaS / Web App):** Structure the system into isolated domains (`modules/<domain>/`) immutably governed by `ARCHITECTURE.md` with zero cross-module `JOIN` queries in application code: SvelteKit (Svelte 5 Runes) + Bun + Drizzle ORM + PostgreSQL + Docker.
   - **Level 3 (High Concurrency / AI):** Structure the system into isolated domains (`modules/<domain>/`) immutably governed by `ARCHITECTURE.md` with zero cross-module `JOIN` queries in application code: Go (`net/http` / Chi + `sqlc` + `pgx`) + SvelteKit/Astro via OpenAPI / ConnectRPC + PostgreSQL.
5. **Human-in-the-loop, atomic commits, and versioning:**
   - Pause on ambiguity (`[ESCALATION_REQUIRED]`).
   - Confirm the hosting provider interactively before generating adapters or Dockerfiles.
   - Record every change via coherent, per-layer atomic commits after human authorization.
   - Automate SemVer versioning with `semantic-release`.

---

## Installation and updates (`bunx`)

This repository runs as a zero-dependency CLI executed directly from GitHub via `bunx`. It leaves your project's `package.json` and `node_modules` clean.

### 1. Install in a new project

From the target project root, run:

```bash
bunx github:alan-vidal/dev-harness install
```

This command copies the base harness files (`AGENT.md`, `STACK.md`, `ARCHITECTURE.md`, `DESIGN_CURATOR.md`, `PRD.md`, `PRD_MODULO.md`, `DESIGN.md`, and `.agents/prompts/*`). It also creates the required operational directories (`docs/specs/`, `.agents/design/`, `.agents/design-reports/`, `.agents/screenshots/`, `.agents/qa-reports/`).

### 2. Update contracts in an existing project

When you update rules in `AGENT.md`, `STACK.md`, `DESIGN_CURATOR.md`, or sub-agent prompts in this repository, sync any active project with:

```bash
bunx github:alan-vidal/dev-harness update
```

| File type              | Behavior on `update`                          | Affected files                                                                                            |
| :--------------------- | :-------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| **Governance engine**  | **Overwritten** with the latest `main` copy.  | `AGENT.md`, `STACK.md`, `ARCHITECTURE.md`, `DESIGN_CURATOR.md`, `PRD_MODULO.md`, `.agents/prompts/SA*.md` |
| **Project definition** | **Preserved intact** (restored if missing).   | `PRD.md`, `DESIGN.md`, `docs/specs/*`, `AGENT_STATE.md`, `DESIGN_BRIEF.md`, `STACK_ADJUSTMENT.md`         |

### 3. Optional local alias

To run the CLI from any directory, add this alias to `~/.zshrc` or `~/.bashrc`:

```bash
alias dev-harness="bunx github:alan-vidal/dev-harness"
```

Run `dev-harness install` and `dev-harness update` thereafter.

---

## Repository structure

```text
dev-harness/
├── .github/
│   └── workflows/
│       └── release.yml                # Publishes GitHub Releases on version tags (v*)
├── bin/
│   └── cli.ts                         # Native Bun installer and updater
├── template/                          # Template distributed to target projects
│   ├── AGENT.md                       # Master orchestrator, triage, gates, and governance
│   ├── STACK.md                       # Immutable contract for architecture, engineering, and CI/CD
│   ├── ARCHITECTURE.md                # Immutable modular monolith contract (Levels 2 and 3)
│   ├── DESIGN.md                      # Immutable contract for visual identity and accessibility
│   ├── DESIGN_CURATOR.md              # UX/UI curator, design skill slots, and brief rules
│   ├── PRD.md                         # Master functional and business contract (SSOT)
│   ├── PRD_MODULO.md                  # Mandatory 7-section template for modules
│   └── .agents/
│       └── prompts/
│           ├── SA1_DESIGN.md          # Phase 3: Art Director (3 parallel lenses)
│           ├── SA2_DESIGN.md          # Phase 5A: Render Inspector (Playwright multi-viewport)
│           ├── SA3_DESIGN.md          # Phase 5B: Minimalist Pruning Auditor (distill / quieter)
│           └── SA_QA.md               # Phase 5: Black-Box E2E Functional Verifier
├── CHANGELOG.md                       # Release history for dev-harness
├── package.json                       # Exposes the "dev-harness" CLI binary for bunx
└── README.md                          # Harness overview and usage documentation
```

> **Note on `.gitignore`:** Every project using this harness must exclude `.agents/` in its `.gitignore` (Section 6 of `STACK.md`) to keep intermediate reports, screenshots, and temporary proposals out of Git history.

---

## Authority map and document boundaries

| Document                | Nature                | Exclusive domain of authority                                                     | Output artifact                             |
| :---------------------- | :-------------------- | :-------------------------------------------------------------------------------- | :------------------------------------------ |
| **`AGENT.md`**          | Orchestrator          | Triage (`FAST_PATH` / `FULL_HARNESS`), sequence, Gates, and permissions           | `./AGENT_STATE.md`                          |
| **`PRD.md`**            | Master contract       | Product, business, scope, RBAC roles, languages, and *Given/When/Then* criteria   | `./docs/specs/<module>.md`                  |
| **`PRD_MODULO.md`**     | Template              | Mandatory 7-section structure for modular specifications                          | `./docs/specs/<module>.md`                  |
| **`STACK.md`**          | **Immutable**         | Architecture, Bun-only, hosting, `i18n`, Zod, SQL, technical skills, and CI/CD    | `./STACK_ADJUSTMENT.md` *(exception)*       |
| **`ARCHITECTURE.md`**   | **Immutable** (L2–L3) | Modular monolith topology, DDD boundaries, SQL isolation, and public facades      | None *(via `./STACK_ADJUSTMENT.md`)*        |
| **`DESIGN.md`**         | **Immutable**         | Global brand invariants, contrast, accessibility, and visual prohibitions         | None *(read-only)*                          |
| **`DESIGN_CURATOR.md`** | UX/UI curator         | Category routing, skill slots, and 5-section brief structure                      | `./DESIGN_BRIEF.md`                         |
| **`SA_QA.md`**          | QA verifier           | Black-box E2E tests with Playwright and anti-false-positive audit                 | `./.agents/qa-reports/<scope>_qa_report.md` |

---

## Execution flow (`FULL_HARNESS`: Phases 0 to 5)

When starting a new project, module, or view, the Orchestrator runs the full cycle across three mandatory gates:

1. **Phase 0: Triage and context**
   - Classify the request (`FAST_PATH` vs. `FULL_HARNESS`).
   - Read `AGENT_STATE.md` and active contracts.
2. **Phase 1: Product gate (`PRD.md` / `PRD_MODULO.md`)**
   - **Gate 1:** Freeze business scope, roles, and functional requirements. Delegate infrastructure and hosting provider selection to Gate 2.
3. **Phase 2: Architecture, hosting, `i18n`, and skills gate (`STACK.md`)**
   - Define the stack level (`Level 1`, `Level 2`, or `Level 3`) and an `i18n` strategy with zero hardcoded copy.
   - **Hosting guardrail:** Confirm the hosting provider interactively with the user (Cloudflare Pages, Vercel, VPS/Coolify, Railway, Fly.io, etc.) before generating adapters, `Dockerfile`, or GitHub Actions.
   - Install authorized skills exclusively via `bunx skills add` (`allowlist-only-no-unverified-exec`).
   - **Gate 2:** Block progress until level, hosting, `i18n`, and skills are confirmed.
4. **Phase 3: Aesthetic direction gate (`DESIGN_CURATOR.md` + `SA1_DESIGN.md`)**
   - Classify the surface (`persuade`, `experience`, `operate`, `read`, `commerce`).
   - Run **3 parallel instances of `SA1_DESIGN.md`** (`Editorial`, `Structural`, `Material`) with `ui-ux-pro-max`. Each instance writes to `./.agents/design/proposal_{{LENS}}.md`.
   - Consolidate the winning proposal into **`./DESIGN_BRIEF.md`** (5 normative sections).
   - **Gate 3:** Block final UI coding until `DESIGN_BRIEF.md` exists.
5. **Phase 4: Controlled implementation**
   - **Level 2 and Level 3:** Build strictly under the modular monolith in `ARCHITECTURE.md` (`modules/<domain>/`, bridge routes in `src/`, and primitives in `shared/`).
   - **Level 1:** Apply Astro's minimal native structure from `STACK.md`.
   - **All levels:** Use a single composition skill (`SLOT_COMPOSITION`: `frontend-design` XOR `minimalist-ui` XOR `ui-taste`).
6. **Phase 5: Visual audit, functional QA, review, and commit**
   - **Phase 5A (`SA2_DESIGN.md`):** Capture automated screenshots at `375px`, `768px`, and `1440px` (`./.agents/screenshots/`) and write quantitative metrics to `./.agents/design-reports/inspector_report.md`.
   - **Phase 5B (`SA3_DESIGN.md`):** Prune 20%–35% of visual noise with `distill` (and dampen with `quieter` if `dampen_trigger: true`).
   - **Phase 5C (UI polish):** Refine micro-interactions and empty, loading, error, keyboard, and `prefers-reduced-motion` states with `emil-design-eng`.
   - **E2E verification (`SA_QA.md`):** Run `bunx playwright test` in black-box mode under the anti-false-positive protocol (zero mocks of internal logic, monitor `pageerror`/`console.error`/HTTP `>=500`, and cover negative paths).
   - **Technical audit and commit:** Audit architecture and SQL (`modern-web-guidance`, **`ARCHITECTURE.md` Checklist in Level 2–3**, `code-reviewer`). Run unit tests (`bun test` / `go test -race`), update `AGENT_STATE.md`, and present the **Conventional Commits** message for explicit user approval.

---

## Sub-agent topology and disjoint permissions

No pair of concurrent sub-agents shares write permissions on the same file:

| Sub-agent                        | Phase | Exclusive write permission                                                   | Restriction / isolation                                              |
| :------------------------------- | :---- | :--------------------------------------------------------------------------- | :------------------------------------------------------------------- |
| **`SA1 — Art Director`** *(3x)*  | `3`   | `./.agents/design/proposal_{{LENS}}.md`                                      | Read-only on code; never touch `DESIGN.md` or `DESIGN_BRIEF.md`.     |
| **`Module Sub-Agent / Builder`** | `4`   | `modules/<module>/`, bridge routes/layouts in `src/`, `shared/`, root config | Never modify foreign modules (`modules/<other>/`) or contracts.      |
| **`SA2 — Render Inspector`**     | `5A`  | `./.agents/screenshots/**` and `./.agents/design-reports/inspector_report.md` | Clean context; read-only on code.                                    |
| **`SA3 — Pruning Auditor`**      | `5B`  | Target UI components in `./src/**` and `./modules/**`                        | Clean context; never edit reports or contracts.                      |
| **`SA_QA — Functional Verifier`** | `5`  | `./tests/e2e/**` and `./.agents/qa-reports/**`                               | Strict black-box; never read or edit `src/` and `modules/`.          |
| **`Auditor / Reviewer`**         | `5`   | None *(Read-only)*                                                           | Audits architecture, parameterized SQL queries, and `git diff`.      |

---

## Unbreakable code conventions

- **Language and characters:** Write all identifiers (variables, functions, types, files) in **English**. Write all comments strictly in **English** using **standard ASCII** (no non-ASCII characters or emojis).
- **Security and data:** Use 100% parameterized SQL queries. Validate all TypeScript inputs exclusively with **Zod**. Store secrets strictly in `.env` with a documented `.env.example`.
- **Version control and versioning (`semantic-release`):** Record every agent change in Git using atomic commits scoped by responsibility (never mix UI files with database migrations), and obtain human authorization before every `git commit`. Automate application versioning via [`semantic-release`](https://github.com/semantic-release/semantic-release) (`fix:` → patch `v1.1.1`, `feat:` → minor `v1.2.0`, `feat!:` / `BREAKING CHANGE:` → major `v2.0.0`), automating both `CHANGELOG.md` updates and **GitHub Releases** publication on every version bump.
