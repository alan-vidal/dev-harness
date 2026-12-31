---
name: stack-architecture-ssot
version: 2.0.0
role: Immutable contract for technology stack, Bun-First policy, hosting, i18n, code quality budgets, security, skills, and CI/CD
immutable_contract: true
output_artifact: ./docs/STACK_ADJUSTMENT.md
authority: "Immutable - Read-only for all agents and skills"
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
supported_levels:
  - level-1-static-landing
  - level-2-saas-web
  - level-3-high-concurrency-ai
---

# Official Technology Stack & Engineering Contract (`.harness/contracts/STACK.md`)

Single Source of Truth (SSOT) for **software engineering, runtime, security, quality budgets, and CI/CD**. Never edit this file directly; record human-approved exceptions in `./docs/STACK_ADJUSTMENT.md` (documenting: exempted rule, replacement, exact scope, CI/skill impact, and mandatory `sunset_date: "YYYY-MM-DD"` verified by `dev-harness check`).

---

## 1. Core Engineering Rules (SSOT)

1. **Bun-Exclusive & Bun-First Policy:** Run all commands, package management, testing, and skill installs exclusively with `bun` / `bunx` (`npm`, `npx`, `yarn`, `pnpm` prohibited). Apply a 3-step dependency hierarchy (see `./.harness/ecosystem.json` for decoupled modern tool capability mappings):
   - **Priority 1 — Native Bun API:** Prefer `Bun.sql`, `bun:sqlite`, `Bun.Cookie`/`CookieMap`, `Bun.password`, `Bun.CryptoHasher`, `Bun.file`/`write`, `Bun.serve`, `bun:test` (*zero external deps*).
   - **Priority 2 — Mature Bun-compatible package (Latest Stable Only):** When native APIs are insufficient (e.g., Drizzle ORM + `drizzle-orm/postgres-js` in L2 for full PostgreSQL session/pool timeouts & `drizzle-kit` parity, Paraglide JS), compare at least **2 mature alternatives** with the user and ALWAYS install via `bun add <pkg>` / `bun add -d <pkg>` (or official scaffolders like `bun create astro` / `bunx sv create`) so Bun resolves the **latest stable (non-beta/alpha/rc/canary)** release live from the registry. **Never hand-type version ranges from memory** into `package.json`, and never install prereleases unless approved in `./docs/STACK_ADJUSTMENT.md`. Verify resolved majors with `bun outdated` (`dev-harness doctor`, which distinguishes peer-constrained frameworks from actionable upgrades).
   - **Priority 3 — Exception:** Approve via `[ESCALATION_REQUIRED]` or `./docs/STACK_ADJUSTMENT.md`.
2. **Hosting Guardrail:** Confirm the hosting provider interactively in Gate 2 before generating deployment adapters, `Dockerfile`, or CI workflows (L1: Cloudflare Pages / Vercel / Netlify / VPS; L2–L3: Coolify / Dokku / Docker Compose / Railway / Fly.io / Cloud).
3. **Internationalization (`i18n`):** When `./docs/PRD.md` requires multilingual support, enforce zero hardcoded UI copy from day one (L1: native Astro `i18n` + typed dicts; L2–L3: Paraglide JS or equivalent Svelte 5 Runes compatible library + localizable error codes in Go).
4. **Code Standards & Function Budgets (Enforced by Biome / `golangci-lint` / `ast-grep`):**
   - **Language:** All identifiers, file names, and comments in **English**; comments strictly **ASCII-only** (zero non-ASCII characters or emojis).
   - **Strict Compiler & Linter Baseline (Day 0):** `tsconfig.json` (resolved across `extends` such as `$app/tsconfig` or `astro/tsconfigs/strict`) MUST enable `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noImplicitReturns`, and `noFallthroughCasesInSwitch`. Enforce `noExplicitAny`, `noNonNullAssertion`, `useDefaultSwitchClause`, `noExcessiveCognitiveComplexity` (max **15**), and `noConsole` (except `shared/logger/`, `seed.ts`, CLI `scripts/`, and tests) via the active `toolchain_profile` (`biome.json` paired with `svelte-check`/`astro check` for `.svelte`/`.astro` overrides and generated `src/lib/paraglide/` exclusions in `bun-biome` **XOR** Oxlint in `vite.config.ts` for `vite-plus`).
   - **Small, focused functions & files:** Single responsibility, zero mutable global state, <= 40–50 lines per function, max 4 positional arguments; soft file ceilings of `<= 500 LOC` for services and `<= 400 LOC` for `.svelte` components.
   - **Validation & Security:** Validate exclusively with **Zod** (in Zod 4+, pair `.trim()` with top-level format validators via `z.string().trim().pipe(z.email())` / `.pipe(z.url())` and `z.strictObject()` / `.strict()` to block mass assignment); Svelte 5 Runes & Attachments (`{@attach ...}`, avoiding deprecated `use:` actions); 100% parameterized SQL; secrets strictly in `.env` validated fail-fast in `shared/config/env.ts` (never `PUBLIC_*`/`VITE_*` secrets or client imports of private env); zero empty `catch {}`. Security `ast-grep` rules are **never ratcheted** by `debt-budget.json`.
   - **Test Isolation & Deep Verification (L2–L3):** Separate `test:unit` (pure `domain/` + `application/` with fake repos, zero DB) from `test:integration` (PostgreSQL `db-test` on `tmpfs`, including negative authz `401`/`403`/`404` tests). CI runs active linter, typecheck, Semgrep OWASP SAST, OSV-Scanner SCA over CycloneDX SBOM, ephemeral DB migrations, and `gitleaks`.
   - **Supply Chain, Skills, MCP & License Compliance:** Generate a CycloneDX SBOM (`dev-harness sbom`) and block incompatible transitive OSS licenses (`GPL`/`AGPL`/`SSPL`/`BSL`/`RSAL`) in CI via `dev-harness check --licenses`. Stage candidate skills in gitignored `.agents/skills/` for `SA_SKILL_AUDITOR` + `dev-harness skill-audit`, then promote approved skills to PR/CI-audited `.harness/skills/`. Restrict MCP configs via `.harness/mcp-allowlist.json` + `CODEOWNERS` (pinned versions, `${ENV_VAR}` secrets only, zero shell wrappers). New dependencies in `package.json`/`go.mod` require human-approved escalation tickets (in CI, `HARNESS_HUMAN_APPROVED_TICKET`). Never introduce `preinstall`/`install`/`postinstall`/`db:push` hooks in `package.json`.
5. **Atomic Commits, Hooks & Releases:**
   - Scope every commit to a single responsibility/layer (never mix UI with DB migrations). Enforce local `pre-commit` (`check --arch`, linter, `gitleaks protect --staged`) and `commit-msg` hooks via `lefthook.yml`.
   - Configure `semantic-release` in GitHub Actions for deployed web applications (`fix:` -> patch, `feat:` -> minor, `feat!:` / `BREAKING CHANGE:` -> major), or a verified pre-release CI gate on SemVer tags (`v*`) for standalone CLI packages.
   - On `FAST_PATH` in a non-protected local branch, agents may create the local atomic commit once all deterministic checks (`lint`, `typecheck`, `check --arch --changed`, `verify-diff`, tests) pass and display a post-commit summary. Require **explicit human approval** before `git push`, PR merge, sensitive/escalation changes, `MODULE_PATH` / `BOOTSTRAP_PATH` Gates 1–3, and releases (prevents approval fatigue on trivial verified work).
6. **`.gitignore` (English, 7 blocks in order):** (1) OS, (2) IDEs, (3) AI Agents excluding `.agents/` and `docs/raw/private/` (**never** ignore `.harness/`), (4) Runtimes/Languages, (5) Frameworks, (6) Testing, (7) Secrets/Logs.

---

## 1.5. Toolchain Profiles (Mutually Exclusive XOR — Selected in Gate 2)

For Level 1 (Astro) and Level 2 (SvelteKit) projects, select exactly ONE `toolchain_profile` in Gate 2 and record it in `./.harness/AGENT_STATE.md`. **Never keep `biome.json` when `toolchain_profile: "vite-plus"` is active.**

| Capability | Profile `"bun-biome"` *(Default)* | Profile `"vite-plus"` *(Opt-in L1/L2)* |
| :--- | :--- | :--- |
| **Package Manager & Runtime** | **Bun** (`bun install`, `bunx`, `oven/bun`) | **Bun** (`bun install`, `bunx`, `oven/bun` — avoid `vp env` Node lock-in unless required) |
| **Dev / Build** | `bun run dev` / `bun run build` (Vite 8+ with native Rolldown) | `bunx vp dev` / `bunx vp build` (Vite+ unified CLI in `vite.config.ts`) |
| **Lint & Format** | `bunx biome check .` (`biome.json` + `svelte-check`/`astro check`) | `bunx vp lint` (Oxlint) + `bunx vp fmt --check` (Oxfmt, zero `biome.json`) |
| **App Unit Tests** | `bun run test:unit` (`bun test`) | `bunx vp test run` (Vitest, separated `unit` vs `integration`) |
| **Arch & E2E Checks** | `dev-harness check --arch` + `ast-grep` + Playwright | Identical (toolchain-agnostic) |

---

## 2. Stack Level Boundaries & Matrix

- **L1 -> L2:** Upgrade when the project needs auth/RBAC, evolving relational migrations, shared mutable state, or Docker packaging.
- **L2 -> L3:** Upgrade when the project needs high concurrency, long-running CPU/AI workers that block the JS Event Loop, or strict memory ceilings.

| Dimension | Level 1: Static / Landing | Level 2: SaaS / Web App | Level 3: High Concurrency / AI |
| :--- | :--- | :--- | :--- |
| **Architecture** | Minimal Astro (`--template minimal`) | Modular Monolith (`ARCHITECTURE.md`) | Go Modular Monolith + Frontend (`ARCHITECTURE.md`) |
| **Runtime / Lang** | Strict TS + **Bun** | Strict TS + **Bun** | **Go** (Backend) + Strict TS + **Bun** (Frontend) |
| **Framework** | Astro (+ optional Svelte) | SvelteKit (Svelte 5 Runes) | Go (`net/http` or Chi) + SvelteKit/Astro |
| **Validation / i18n** | Zod / Native Astro `i18n` | Zod / Paraglide JS | Zod (FE) + Go struct validation / localizable codes |
| **Database / Access** | Optional (`Bun.sql`) | PostgreSQL + Drizzle ORM + Kit | PostgreSQL + `sqlc` + `pgx` |
| **API / Events** | Typed Astro endpoints | SvelteKit Loaders/Actions + `shared/events/` | OpenAPI 3.1 / ConnectRPC + `internal/workers/` |
| **Quality & Arch** | Biome + `ast-grep` + `SA_QA` | Biome + `ast-grep` + `bun test` + `dev-harness check --arch` + `SA_QA` | `golangci-lint` + Biome + `ast-grep` + `go test -race` + `dev-harness check --arch` + `SA_QA` |
| **Cache & Proxy (OSI Opt-In)** | Hosting edge / Caddy (`Apache-2.0`) | Optional **Valkey** (`BSD-3-Clause`) / Memcached (`BSD-3-Clause`) via `CachePort` | **Valkey** (`BSD-3-Clause`) + Varnish/NGINX OSS (`BSD-2-Clause`) / PG Read Replicas |
| **Local Infra & CI** | GitHub Actions + `semantic-release` + Hosting adapter | + `docker-compose.yml` (PG) + `Dockerfile` (`oven/bun`) | + `docker-compose.yml` (PG) + `Dockerfile` (`distroless` Go + FE) |

> **OSI License Guardrail (Cache/Proxy):** Prefer OSI-approved permissive engines (**Valkey**, **Memcached**, **Varnish**, **NGINX OSS**, **Caddy**, **Apache Traffic Server**). Do **not** recommend source-available or non-OSI engines (e.g., Redis 7.4+ `RSALv2/SSPLv1`, Dragonfly `BSL 1.1`) as defaults.

---

## 3. Engineering Skills Catalog (Bun-Exclusive Allowlist)

Install only from official repositories via `bunx skills add <URL>@<COMMIT_SHA_OR_TAG> --skill <NAME>` under `allowlist-only-no-unverified-exec` (pin to an immutable tag or commit SHA; never track floating branches). Always translate `npm`/`npx` references to `bun`/`bunx`.

| Skill | Official Repository | Role | Levels | Bun Override |
| :--- | :--- | :--- | :--- | :--- |
| `modern-web-guidance` | Internal | Architectural Auditor | L1, L2, L3 | Native |
| `code-reviewer` | `google-gemini/gemini-cli` | Diff & PR Reviewer | L1, L2, L3 | Use `bunx biome`, `bun test`, `go test -race`, `bunx playwright test` |
| `svelte-code-writer` | `sveltejs/ai-tools` | Collaborator / Validator | L2 (opt L1/L3) | `bunx @sveltejs/mcp` |
| `svelte-core-bestpractices` | `sveltejs/ai-tools` | Preventive Collaborator | L2 (opt L1/L3) | None |
| `postgresql-optimization` | `github/awesome-copilot` | Data & Query Auditor | L2, L3 (opt L1) | None |

Before adding any extra skill, report 5 criteria to the human: (1) Utility, (2) Compatibility, (3) `STACK.md` impact, (4) Zero overlap, (5) Security (`no-unverified-exec`).

---

## 4. Hard Guardrails

1. Never edit `STACK.md` directly (use `./docs/STACK_ADJUSTMENT.md`).
2. Never use `npm`, `npx`, `yarn`, or `pnpm`.
3. Never configure hosting adapters, `Dockerfile`, or CI before confirming hosting in Gate 2.
4. Never mix software engineering with aesthetic design (`./DESIGN.md` / `./.harness/contracts/DESIGN_CURATOR.md`).
5. Never publish a release without a green CI verification gate (tests, lint, typecheck, `check --arch --strict`, and `gitleaks`).
