---
name: stack-architecture-ssot
version: 1.11.0
role: Immutable contract for software design, architecture, engineering, Bun-only runtime, hosting, i18n, technical skills, CI/CD, and semantic-release
immutable_contract: true
output_artifact: ./docs/STACK_ADJUSTMENT.md
last_updated: "2026-12-13"
author: "Software Architecture and Engineering"
authority: "Immutable — Read-only for all agents and skills"
orchestrator: ./.harness/AGENT.md
related_contracts:
  product: ./docs/PRD.md
  architecture: ./.harness/contracts/ARCHITECTURE.md
  design_invariants: ./DESIGN.md
  design_curator: ./.harness/contracts/DESIGN_CURATOR.md
  qa_verifier: ./.harness/prompts/SA_QA.md
skill_install_policy: allowlist-only-no-unverified-exec
runtime_policy: bun-only-no-npm-npx
git_commit_policy: mandatory-atomic-commit-and-wait-approval
release_policy: semantic-release-conventional-commits
hosting_confirmation_policy: ask-before-scaffolding
i18n_policy: level-appropriate-bilingual-support
subagent_orchestration: required
human_in_the_loop: required
conflict_resolution: pause-and-ask-human
supported_levels:
  - level-1-static-landing
  - level-2-saas-web
  - level-3-high-concurrency-ai
tags:
  - software-architecture
  - immutable-contract
  - modular-monolith
  - bun-only
  - i18n
  - hosting-guardrail
  - astro
  - sveltekit
  - typescript
  - zod
  - golang
  - postgresql
  - drizzle-orm
  - playwright
  - github-actions
  - semantic-release
---

# Official technology stack and architecture specification (`.harness/contracts/STACK.md`)

This document is the **immutable (Read-Only) contract** serving as the single source of truth (SSOT) for **software design, architecture, and engineering**. Keep `STACK.md` unmodified across all agents, sub-agents, and skills.

> **Per-project adjustment protocol (`./docs/STACK_ADJUSTMENT.md`):** When a project requires an exception to `STACK.md` (for example, using **Rust** instead of Go for a compute-intensive Level 3 engine), do **not** edit `STACK.md`. Pause (`pause-and-ask-human`) and present the technical justification. After human approval, generate the project artifact **`./docs/STACK_ADJUSTMENT.md`** documenting: (1) the exempted `STACK.md` rule, (2) the replacement technology or rule, (3) exact project scope, and (4) impact on CI/CD and skills.

> **Scope:** `STACK.md` governs **software design** exclusively. Aesthetic and UI design live in `./DESIGN.md` and `./.harness/contracts/DESIGN_CURATOR.md`.

## 1. Purpose and agent rules

1. **Immutability:** `STACK.md` overrides any external convention or skill. Exceptions apply only when recorded in a human-approved `./docs/STACK_ADJUSTMENT.md`.
2. **Exclusive runtime (Bun):** Use **Bun** (`bun`, `bun install`, `bun add`, `bunx`, `bun test`) for every project and skill installation. Never use `npm`, `npx`, `yarn`, or `pnpm`.
3. **Hosting guardrail (mandatory):** Once the project and stack level are defined, ask the user which hosting service will be used before generating adapters, `Dockerfile`, or GitHub Actions pipelines:
   - *Level 1:* Cloudflare Pages, Vercel, Netlify, GitHub Pages, or self-hosted VPS.
   - *Level 2 and Level 3:* Self-managed VPS (Coolify / Dokku / Docker Compose), Railway, Fly.io, Render, or Cloud (AWS / GCP / Azure).
4. **Level-appropriate internationalization (`i18n`):** When `./docs/PRD.md` requires bilingual or multilingual support, build `i18n` into the base architecture with zero hardcoded UI copy:
   - *Level 1 (Astro):* Astro's native `i18n` routing (`astro.config.mjs`) + typed per-language dictionaries.
   - *Level 2 and Level 3 (SvelteKit / Frontend TS):* Lightweight, typed library compatible with Svelte 5 Runes (e.g., **Paraglide JS** or an equivalent evaluated under the don't-reinvent-the-wheel rule) + language detection/persistence.
5. **"Bun-First" policy and don't reinvent the wheel:** For any technical or cross-cutting capability (authentication, cookies, hashing, SQL, files, HTTP/WebSockets, testing, payments, queues, or email), apply this 3-step hierarchy:
   - **Priority 1: Native Bun API.** Check whether Bun provides a built-in native primitive before adding external packages (e.g., `Bun.sql` or `bun:sqlite` for data; `Bun.Cookie` and `Bun.CookieMap` for cookies; `Bun.password` and `Bun.CryptoHasher` for hashing/cryptography; `Bun.file()` / `Bun.write()` for files; `Bun.serve()` for HTTP/WebSockets; `bun:test` for testing). If the native primitive covers the use case, use it exclusively (*zero external dependencies*).
   - **Priority 2: Bun-compatible ecosystem.** If the native API has a justified limitation (or the framework requires a dedicated adapter such as Drizzle or Paraglide JS), do not build from scratch. Present at least **2 mature compared alternatives** compatible with `bun` / `bunx` to the human before installing.
   - **Priority 3: External exception.** Justify and approve any dependency outside this hierarchy via `[ESCALATION_REQUIRED]` or `./docs/STACK_ADJUSTMENT.md`.
6. **Latest stable version:** Install the latest compatible stable version of each dependency.
7. **Mandatory version control, atomic commits, and `semantic-release`:**
   - **Commit per change:** Record every repository change in Git to support auditing and immediate rollback (`git revert`).
   - **Strict file coherence:** Include only files aligned with a single scope and type in each commit. Never mix dissimilar layers in one commit (e.g., never bundle UI changes in `src/` or `ui/` with database schemas or migrations in `infrastructure/` or `shared/database/`).
   - **Automated versioning (`semantic-release`):** Configure [`semantic-release`](https://github.com/semantic-release/semantic-release) in GitHub Actions (run via `bunx semantic-release` with the `@semantic-release/github` plugin and `GITHUB_TOKEN` with `contents: write` permission) to calculate SemVer versions, update `CHANGELOG.md`, create the `vX.Y.Z` tag, and automatically publish the **GitHub Release** with release notes from Conventional Commits on `main`:
     - `fix:` → Increments **patch** (`v1.1.0` → `v1.1.1`).
     - `feat:` → Increments **minor** (`v1.1.0` → `v1.2.0`).
     - `feat!:` or `BREAKING CHANGE:` in the commit footer → Increments **major** (`v1.1.0` → `v2.0.0`).
     - Other prefixes (`docs:`, `chore:`, `refactor:`, `test:`, `ci:`, `perf:`) record history without bumping the version by default.
   - **Authorization gate:** Before running `git commit`, show the exact commit message, SemVer version impact, and included files, then wait for explicit user approval.
8. **Code language and characters:** Write all variables, functions, types, and code files in **English**. All comments must be written strictly in English using standard ASCII only (no accents, special characters, or emojis).
9. **Per-level rules:**
   - **Level 1:** Initialize a blank Astro project (`bun create astro@latest -- --template minimal`). Prioritize pure `.astro` without forcing Svelte islands, and omit any database unless required.
   - **Level 2:** Build a modular monolith in SvelteKit + Bun + Drizzle ORM + PostgreSQL + Docker (no parallel Go server).
   - **Level 3:** Use Go as the concurrent/AI core + SvelteKit/Astro as the frontend communicating via OpenAPI/ConnectRPC.

## 2. Level selection boundaries

- **Level 1 -> Level 2:** Upgrade when the project requires authentication/RBAC, relational mutations with evolving migrations, complex shared state, or Docker packaging.
- **Level 2 -> Level 3:** Upgrade when the project requires massive concurrency, long-running workers that block the JS Event Loop, advanced AI/streaming pipelines, or strictly bounded memory.

## 3. Technology stack by dimension

| Dimension                         | Level 1: Landing / Static                                                        | Level 2: SaaS / Web App                                                                   | Level 3: High Concurrency / AI                                                                             |
| :-------------------------------- | :------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| **Architecture**                  | Minimal Astro structure.                                                         | Full-Stack Modular Monolith.                                                              | Modular Monolith in Go (microservices by exception).                                                       |
| **Language / Runtime**            | Strict TypeScript + **Bun**.                                                     | Strict TypeScript + **Bun**.                                                              | **Go** (Backend) + strict TS + **Bun** (Frontend).                                                         |
| **Framework**                     | Astro (`minimal`) + Svelte (optional).                                           | SvelteKit (Svelte 5 Runes).                                                               | Go (`net/http` or Chi) + SvelteKit/Astro.                                                                  |
| **TS Validation**                 | Zod.                                                                             | Zod.                                                                                      | Zod (Frontend).                                                                                            |
| **Internationalization (`i18n`)** | Native Astro `i18n` + TS dictionaries (if applicable).                           | Paraglide JS / typed `i18n` in SvelteKit (if applicable).                                 | Typed `i18n` on Frontend + localizable error codes in Go (if applicable).                                  |
| **Styling / UI**                  | Tailwind CSS (`DESIGN.md` + `DESIGN_CURATOR.md`).                                | Tailwind CSS (`DESIGN.md` + `DESIGN_CURATOR.md`).                                         | Tailwind CSS (`DESIGN.md` + `DESIGN_CURATOR.md`).                                                          |
| **Database**                      | Optional (PostgreSQL if applicable).                                             | PostgreSQL (Mandatory).                                                                   | PostgreSQL (Mandatory).                                                                                    |
| **Data Access**                   | Parameterized driver (`Bun.sql` / `postgres.js`).                                | Drizzle ORM + Drizzle Kit.                                                                | `sqlc` + `pgx`.                                                                                            |
| **API Contract**                  | Typed Astro endpoints.                                                           | SvelteKit Loaders / Actions.                                                              | OpenAPI 3.1 (TS client) or ConnectRPC.                                                                     |
| **Quality / Tests / QA**          | Biome + `modern-web-guidance` + `SA_QA` (Playwright).                            | Biome + `modern-web-guidance` + `bun test` + `SA_QA` (Playwright).                        | `golangci-lint` + Biome + `go test -race` + `SA_QA` (Playwright).                                          |
| **CI/CD, Release & Hosting**      | GitHub Actions + `semantic-release` (`CHANGELOG` & GitHub Releases via `bunx`) + adapter per confirmed hosting. | GitHub Actions + `semantic-release` (`CHANGELOG` & GitHub Releases via `bunx`) + Docker (`oven/bun`) per confirmed hosting. | GitHub Actions + `semantic-release` (`CHANGELOG` & GitHub Releases via `bunx`) + Docker (`distroless` Go + Frontend) per confirmed hosting. |

## 4. Official references

- **Frontend/Runtime:** Astro (`docs.astro.build`), Svelte 5 (`svelte.dev/docs`), Bun (`bun.sh/docs`), TypeScript (`typescriptlang.org/docs`), Zod (`zod.dev`), Tailwind (`tailwindcss.com/docs`), Paraglide JS (`inlang.com/m/gerre34r/library-inlang-paraglideJs`).
- **Backend/Data:** Go (`go.dev/doc`), PostgreSQL (`postgresql.org/docs`), Drizzle (`orm.drizzle.team/docs`), sqlc (`docs.sqlc.dev`), pgx (`pkg.go.dev/github.com/jackc/pgx/v5`), OpenAPI (`swagger.io/specification`).
- **Quality/Infra:** Playwright (`playwright.dev/docs`), Biome (`biomejs.dev`), Docker (`docs.docker.com`), GitHub Actions (`docs.github.com/en/actions`), Conventional Commits (`conventionalcommits.org`), semantic-release (`github.com/semantic-release/semantic-release`).

## 5. Engineering skills catalog and governance

### 5.1. Safe installation (Bun-exclusive)

- Install skills exclusively from official repositories via `bunx skills add <URL> --skill <NAME>`.
- Operate under `allowlist-only-no-unverified-exec` (inspect `SKILL.md` before executing commands).
- `STACK.md` always takes precedence: translate every internal `npm`/`npx` command to `bun`/`bunx`.

### 5.2. Approved base skills

| Skill                       | Official repository        | Operational role               | Levels               | Bun override                                                                                        |
| :-------------------------- | :------------------------- | :----------------------------- | :------------------- | :-------------------------------------------------------------------------------------------------- |
| `modern-web-guidance`       | Internal                   | **Architectural Auditor**      | L1, L2, L3           | Native.                                                                                             |
| `code-reviewer`             | `google-gemini/gemini-cli` | **Reviewer** (`git diff` / PRs) | L1, L2, L3          | Replace `npm run preflight` with `bunx biome`, `bun test`, `go test -race`, `bunx playwright test`. |
| `svelte-code-writer`        | `sveltejs/ai-tools`        | **Collaborator / Validator**   | L2 (optional L1/L3)  | Use `bunx @sveltejs/mcp` instead of `npx`.                                                          |
| `svelte-core-bestpractices` | `sveltejs/ai-tools`        | **Preventive Collaborator**    | L2 (optional L1/L3)  | None.                                                                                               |
| `postgresql-optimization`   | `github/awesome-copilot`   | **Data Collaborator / Auditor** | L2, L3 (optional L1) | None.                                                                                               |

### 5.3. Evaluation of additional per-project skills

Before adding extra skills, evaluate and report 5 criteria to the human: **(1) Real utility**, **(2) Technical compatibility**, **(3) Impact on `STACK.md`**, **(4) Operational concurrency / zero overlap**, and **(5) Security (`no-unverified-exec`)**. Always install via `bunx skills add`.

## 6. Architecture, code, and `.gitignore` standards

- **Modular monolith (Level 2 and Level 3):** Follow `./.harness/contracts/ARCHITECTURE.md` strictly. Never write cross-module `JOIN` queries in application code; use public facades or dedicated read-only views authorized in `./docs/STACK_ADJUSTMENT.md`.
- **Simple, parameterized functions:** Enforce single responsibility, zero mutable global state, and concurrency safety.
- **TypeScript / Zod / Svelte 5:** Enable `"strict": true`, validate exclusively with **Zod**, and use **Svelte 5 Runes** (`$state`, `$derived`, `$effect`, `$props`) exclusively.
- **Black-box E2E verification:** Delegate to sub-agent `./.harness/prompts/SA_QA.md` in Phase 5 (Playwright via `bunx playwright test`).
- **Security:** Use 100% parameterized SQL queries; keep secrets strictly in environment variables (`.env` + `.env.example`).
- **`.gitignore` in English:** Include the 7 standard blocks in English in order: (1) OS, (2) IDEs, (3) AI Agents including `.agents/` (ephemeral reports, screenshots, proposals, and local skills — **never** ignore `.harness/`, which must remain tracked in Git), (4) Runtimes/Languages, (5) Frameworks, (6) Testing, (7) Secrets/Logs.

## 7. Explicit restrictions (critical guardrails)

1. **DO NOT edit `STACK.md`** (use `./docs/STACK_ADJUSTMENT.md` with prior human approval).
2. **DO NOT use `npm`, `npx`, `yarn`, or `pnpm`** under any circumstances; use only **Bun**.
3. **DO NOT mark a task complete without proposing its commit, nor run `git commit` without first showing the Conventional Commits message, included files, and receiving explicit user approval.**
4. **DO NOT configure deployment adapters, `Dockerfile`, or CI/CD before asking and confirming the hosting service.**
5. **DO NOT hardcode UI copy when the project requires bilingual or multilingual support (`i18n`).**
6. **DO NOT reinvent the wheel** without first comparing at least 2 mature alternatives.
7. **DO NOT mix software design with aesthetic design** (`./DESIGN.md` / `./.harness/contracts/DESIGN_CURATOR.md`).
8. **DO NOT name variables, functions, or write code comments in any language other than English, and never use non-ASCII characters or emojis in comments.**
9. **DO NOT build SQL via string concatenation or expose secrets in Git.**
10. **DO NOT use validation libraries other than Zod in TS or legacy syntax in Svelte.**
11. **DO NOT install external packages for capabilities natively covered by Bun** (e.g., cookies, password hashing, simple SQL, file I/O, or test runners).
12. **DO NOT mix changes from different layers or domains in one commit** (e.g., UI/styles with database migrations), and never create manual version tags or **GitHub Releases** bypassing `semantic-release`.
