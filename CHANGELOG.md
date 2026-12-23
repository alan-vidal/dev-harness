# Changelog

All notable changes to `dev-harness` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-23

### Added
- **3 new `ast-grep` static code-quality rules (`Q-06`):**
  - `.harness/rules/no-unsafe-double-cast.yml` (blocks `as unknown as` / `as any as` type escapes).
  - `.harness/rules/no-fetch-without-signal.yml` (requires explicit `AbortSignal`/timeout options on `fetch()`).
  - `.harness/rules/no-io-in-db-transaction.yml` (blocks external `fetch()` calls inside `db.transaction(...)`).
- **Canonical Gate 2B HTTP/action wrappers (`Q-06`):** `dev-harness scaffold --gate2b` now scaffolds `shared/errors/wrappers.ts` (`runAction`, `runApiHandler`, `guarded`) and `checkGate2BFoundations` verifies its presence; `shared/errors/pg-error.ts` now uses safe runtime field narrowing instead of `as PgLikeError`.
- **Dead-code & unused-export enforcement (`Q-05`):** Added `knip` (`knip.json`, `bun run knip`) to local scripts, `.github/workflows/ci.yml`, and `.github/workflows/release.yml`, and updated `tsconfig.json` `types` from unlisted `bun-types` to `bun`.
- **Bounded subprocess runner (`Q-01`):** Added `bin/lib/exec.ts` (`runProcess` with default `15s` timeout + `proc.kill()` cleanup) used by all CLI subprocess invocations (`ast-grep.ts`, `git-ref.ts`, `verify-diff.ts`).

### Changed
- **Modularized CLI internals (`Q-02`, `Q-03`, `Q-04`):**
  - Split `arch-scan.ts` (597 LOC) into focused `<= 276 LOC` modules (`arch-scan.ts`, `scan-ts.ts`, `scan-ts-hygiene.ts`, `scan-go.ts`, `scan-sql-secrets.ts`), split `check.ts` (`check.ts` + `check-integrity.ts`), extracted `git-ref.ts` from `fs-ops.ts`, and extracted `scaffold-templates.ts` from `scaffold.ts`.
  - Unified YAML frontmatter and `AGENT_STATE.md` metadata parsing in `bin/lib/frontmatter.ts` across `check.ts`, `verify-diff.ts`, `doctor.ts`, and `fs-ops.ts`.
  - Replaced all unvalidated JSON `as ...` casts in `bin/lib/` (`manifest.ts`, `debt.ts`, `learn.ts`, `check-integrity.ts`) with runtime type guards, eliminated boolean flag parameters in favor of typed options objects, and injected deterministic dates (`now?: Date` / `todayIso?: string`) in `map.ts` and `debt.ts`.
  - Migrated `biome.json` to Biome 2.6 schema (0 `DEPRECATED` infos).
- **Hardened error visibility (`Q-01`):** `verify-diff` now fails explicitly when Git is unavailable/corrupt instead of silently returning `[]` -> `PASS` (while properly handling unborn `HEAD` repositories); `pathExists` only suppresses `ENOENT` and rethrows permission/filesystem errors; `git-ref.ts` executes remote git commands from `tmpdir()` to avoid broken parent worktree `.git` interference.
- **Atomic unit tests & >94% coverage (`Q-05`):** Split monolithic tests into focused `<= 40 LOC` test blocks across `tests/unit.test.ts` and `tests/unit-governance.test.ts` (35/35 passing, 94.42% line coverage in `bin/lib/`).

## [0.3.0] - 2026-12-23

### Added
- >1-Year production sustainability & anti-technical-debt upgrades (Waves 1–3):
  - **Zero-downtime SQL guardrails (`DT-01`):** `verify-diff` and `check --arch` now block `RENAME COLUMN/TABLE`, `ALTER COLUMN ... TYPE`, `ADD COLUMN ... NOT NULL` without `DEFAULT`, and `CREATE INDEX` without `CONCURRENTLY` (unless `--approved-escalation`).
  - **Debt ratchet & hard ceilings (`DT-02`):** `.harness/debt-budget.json` (`check --arch --snapshot-debt`) prevents legacy debt from growing, plus hard LOC ceilings (`>650` service, `>500` `.svelte`, `>300` `shared/`).
  - **Code hygiene & anti-suppression (`DT-03`):** Added `no-unjustified-suppression.yml` (`@ts-ignore`, `@ts-nocheck`, unjustified `biome-ignore`), `no-unticketed-todo.yml` (`TODO(#123):`), and `knip` + `jscpd <= 5%` in `template/.github/workflows/ci.yml`.
  - **Anti-context-rot & version pin sync (`DT-04`, `DT-06`, `DT-07`):** `check` now validates live file paths in `EXEMPLARS.md`, enforces `sunset_date` expiration on `STACK_ADJUSTMENT.md`, `DESIGN_BRIEF.md` and `shared/flags/registry.json`, detects `lefthook.yml`/`ci.yml` version drift, and advises on stale wiki (>180d) or `DECISIONS.md` (>400 lines); `update` automatically syncs `dev-harness#vX.Y.Z` pins; `learn --prune` archives promoted lessons.
  - **`REFACTOR_PATH` & multi-module splits (`DT-08`):** Added `REFACTOR_PATH` lane in `AGENTS.md`/`AGENT.md` and `--modules a,b` support in `verify-diff`.
  - **Production debugging, multi-tenancy & automation (`DT-05`, `DT-09`, `DT-10`, `DT-11`):** Upgraded `scaffold --gate2b` with `Error.cause`, `AsyncLocalStorage` `requestId` logger correlation, `shared/flags/registry.json`, and monthly range-partitioned `0000_audit_logs_partitioned.sql`; added `.github/dependabot.yml` (repo & template), versioned `shared/events/` check, `multitenancy: true` `tenant_id` check, and automatic route prefix grouping in `dev-harness map` (>40 routes).

## [0.2.0] - 2026-12-23

### Added
- Day-2 copilot & scalability upgrades (Blocks A–C):
  - Lightweight L1 install profile (`dev-harness install --level l1`) omitting L2/L3-only contracts and DB/Valkey rules with profile-aware `check`.
  - Incremental brownfield & fast pre-commit mode (`dev-harness check --arch --changed`), plus `dev-harness scaffold --gate2b` (minimal Day-0 `env`, `logger`, `app-error`, `pg-error`, `auth/context`, `hooks.server.ts`) and automatic Gate 2B static checks.
  - Compact Module mode in `ARCHITECTURE.md` (4-file CRUD layout expanding to `domain/application/infrastructure` at `> 250 LOC`).
  - O(1) cold-start `AGENT_STATE.md` (module DAG owned exclusively by `.agents/repo_map.md` to scale past 100+ modules).
  - Full Level 3 coverage (`frontend/src/**`, `cmd/**/*.go`, Go `fmt.Sprintf` SQLi, `go`/`golangci-lint` in `doctor`, `SA3_DESIGN` `frontend/src/**`), Astro `src/pages/**` route discovery, Svelte `<style>` layout-thrash AST rule, compile-time `import type` allowance on barrels, untracked file + `--module <slug>` enforcement in `verify-diff`, automatic deprecated governance cleanup on `update` (`.harness/rules/sgconfig.yml`), and pinned `dev-harness#v<version>` / local binary hooks & CI templates.
- Governance audit remediation (Waves 1–3): pinned SHA-40 GitHub Actions + `permissions: contents: read` + pre-release verification gate in `release.yml`, pinned SemVer/SHA `dev-harness update --ref`, `.gitleaks.toml`, `SECURITY.md`, `CONTRIBUTING.md`, `tsconfig.json`, `biome.json`, and `bun.lock`.
- Shift-left template deliverables deployed by `dev-harness install` (preserved on `update`): `.gitignore` (auto-merged if present), `lefthook.yml`, `.github/workflows/ci.yml`, and `.github/CODEOWNERS`.
- New `dev-harness verify-diff --agent <ID>` command enforcing sub-agent `write_permissions`/`forbidden_writes` and blocking unapproved destructive SQL (`DROP`/`TRUNCATE`) and sensitive auth/infra edits (`--approved-escalation`).
- Real `@ast-grep/cli` integration (resolving `ast-grep` safely without Linux `/usr/bin/sg` collision, `.harness/sgconfig.yml` with `*.svelte` `languageGlobs`, fixed Rust-compatible `no-unsafe-html.yml`, and 10th rule `no-layout-thrash-animation.yml`), plus anti-bypass checks for dynamic `import()`, `Bun.env`, `{@html}`, repo-wide secrets (including tests/fixtures/Go/specs), deterministic cycle sorting, `lessons.jsonl` validation, and `doctor --strict`.
- Canonical 11-layer architecture mapping in `ARCHITECTURE.md` with Unified Split Barrels (`$modules/<d>` server-only vs. `$modules/<d>/client` client-safe), micro/macro dependency rules, atomic RBAC (`requirePermission`), repository DI for DB-free unit tests, PostgreSQL intra-module hygiene (B-Tree FK indexes, zero `db:push`, unified `audit_logs`, `pg-error.ts`, pool fan-out ceiling), async events/outbox, and AI isolation.
- Blocking **Gate 2B — Day-0 Foundations** in `BOOTSTRAP_PATH` (L2–L3) and on-demand **Pre-Production Hardening Gate** in `AGENT.md`.
- Three-lane layer-aware triage (`FAST_PATH`, `MODULE_PATH`, `BOOTSTRAP_PATH`) with lazy context loading and `recommended_model_tier` across all sub-agents.
- New sub-agent prompts: `SA_BUILDER.md` (Layer Impact Manifest, Inner Loop, Module DoD) and `SA_AUDITOR.md` (read-only diff/arch auditor running in parallel with `SA_QA`).
- Structured L1–L3 memory hierarchy (`AGENT_STATE.md`, `CURRENT_HANDOFF.md`, `DECISIONS.md`, `EXEMPLARS.md`, `lessons.jsonl`, scoped `memory/rules/*.md`), on-demand domain wiki (`docs/wiki/` + `WIKI_MEMORY.md` + `docs/wiki/glossary/security-and-motion.md` + gitignored `docs/raw/private/`), layer-ordered tactical tasks (`PRD_TASKS.md` -> `docs/specs/<module>.tasks.md`), and 9 deterministic `ast-grep` rules (`.harness/rules/`).
- Shift-left web security baseline (Argon2id `Bun.password`, secure cookies, CSRF, 4 security headers, CORS allowlist, rate-limiting, real MIME uploads, recovery link TTL, Pre-Prod `bun audit`/`gitleaks`/HTTPS/HSTS/rotation runbook), OSI-licensed opt-in caching & lightweight CQRS contract (`Cache-Control: private, no-store`, Valkey `CachePort` with tenant namespace/jitter/single-flight, AI SHA-256 cache), and GPU/A11y motion invariants (`transform`/`opacity`, interruptible transitions, `CLS = 0` skeletons, `prefers-reduced-motion` audited by `SA2_DESIGN`).
- Mutually exclusive `toolchain_profile` (XOR in Gate 2: `"bun-biome"` vs. `"vite-plus"` with `vp` / Oxlint / Oxfmt / Vitest) enforced in `STACK.md`, `SA_BUILDER.md`, and `dev-harness doctor`.
- Modular Bun CLI (`bin/lib/*`) adding `check --arch` (TS/Svelte + Go L3 + `ast-grep` runner + XSS `{@html}`, `sql.raw` interpolation, literal secrets, `.env` gitignore, RBAC/console/LOC guardrails + wiki link/secret scanner), token/line budget guardrails, `map`, `doctor`, and `learn` commands, plus automated `bun test` suite and GitHub Actions CI.

### Changed
- Restricted `SA3_DESIGN.md` `write_permissions` strictly to UI component paths and closed the visual verification loop (`SA2 -> SA3 -> SA2`) on delta routes only.
- Added bounded retry circuit breakers (`max_loop_iterations`) and output budgeting across Phase 4–5 loops.

## [0.1.0] - 2026-12-10 (Beta)

### Added
- Initial public beta release of `dev-harness`.
- Bun-exclusive CLI (`bin/cli.ts`) supporting `install` and `update` via `bunx github:alan-vidal/dev-harness`.
- Complete SSOT governance contracts under `template/`: `AGENT.md`, `STACK.md`, `ARCHITECTURE.md`, `DESIGN.md`, `DESIGN_CURATOR.md`, `PRD.md`, and `PRD_MODULO.md`.
- Clean-context sub-agent prompts under `template/.harness/prompts/`: `SA1_DESIGN.md`, `SA2_DESIGN.md`, `SA3_DESIGN.md`, and `SA_QA.md`.
- Tag-triggered GitHub Actions workflow (`.github/workflows/release.yml`) for automated GitHub Releases.
