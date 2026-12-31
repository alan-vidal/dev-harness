# Changelog

All notable changes to `dev-harness` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.6.0] - 2026-12-31

### Added
- **Semantic `package.json` Diffing & Monotonic `AGENT_STATE.md` Gate (`ID-F-01`, `ID-F-04`):** Replaced fragile regex dependency scanning with semantic JSON diffing against `baseRef`/`HEAD` (allowing Dependabot minor/patch bumps and benign scripts while blocking new packages, non-registry specs, unlisted `trustedDependencies`, and lifecycle hooks). Replaced the broad `.harness/**` control-plane glob with exact immutable paths plus monotonic posture validation on `AGENT_STATE.md` so ADRs, lessons, and `gate_*` progress updates never trigger false HITL escalations.
- **Offline Doctor Mode & L3 CI Parity (`ID-F-07`):** Added `dev-harness doctor --offline` (skips network `bun outdated` checks in CI), fail-closed JSONC validation for malformed `tsconfig.json` and disabled `biome.json` linters/overrides, L3 `frontend/` support across `template/.github/workflows/ci.yml` and `template/lefthook.yml`, and `vite-plus` test execution support.
- **Slim L1 Orchestrator (`L1_SLIM_AGENT_MD`) & Session Handoff Schema (`ID-F-15`):** Deployed a lightweight L1 `.harness/AGENT.md` for Astro projects without backend/Go dead references, added a compact `.agents/handoff.md` checkpoint schema in `AGENT.md`, and clarified `.agents/skills/` (staging) to `.harness/skills/` (tracked) promotion.
- **Round-3 Certification Regression Suite:** Added `tests/unit-audit-round3-certification.test.ts` and hardened `tests/unit-audit-stage3-meta.test.ts` with exact failure assertions and programmatic 55/55 AST rule ID + zero `#L<N>` anchor checks.

### Security
- **Closed Critical Fail-Open Gaps (`ID-F-02`, `ID-F-03`, `ID-F-05`, `ID-F-06`):** Enforced strict `status !== "verified"` and rejected future `lastVerifiedAt` dates in `check --db-policy --prod`; validated cloud CLI JSON posture and redacted output in `scripts/cloud-verify.ts`; promoted authz, HMAC, tenant isolation, cross-schema SQL, secret, XSS, SQLi, suppression, `no-unstrict-zod-input`, `no-io-in-domain`, and `no-server-global-mutable-cache` into un-ratcheted `securityIssues`; validated numeric `runId`, confined lesson paths, and matched branch/HEAD SHA in `ci-watch`; expanded `SENSITIVE_FOUNDATION_PATTERNS`, `UNSAFE_SQL_MIGRATION_PATTERNS` (`ALTER POLICY`, `BYPASSRLS`, `GRANT ... TO PUBLIC`, weakened audit trigger functions), and `CODEOWNERS` (`/scripts/` in meta-repo, hooks/configs/IaC/MCP in template); added anti-TOCTOU label-timestamp verification in template CI and rejected `--files` CLI overrides when `CI=true`.
- **Hardened Scanners, Supply Chain & Runtime Scaffolds (`ID-F-08`, `ID-F-11`, `ID-F-12`, `ID-F-13`, `ID-F-16`):** Excluded `JSON|Date|URL|Number` from `.parse(` authz validator check; aligned comment-stripped offsets for multi-method `+server.ts`, `+page.server.ts` actions, root `+server.ts`/`fallback`, and Go per-handler checks (`http`/`rpc`/`grpc`/`connect`); expanded `no-skipped-tests`, `no-command-injection` (`Bun.$`, `{ shell: true }`), `no-sql-string-interp` (`.unsafe`), `no-svelte-server-barrel`, `no-raw-env`, `no-unsafe-double-cast`, and `go-no-unscoped-goroutine`; hardened `mcp-audit.ts` (remote `url`/`headers`, `bun x`/`uvx`/`deno`/`docker`, `--package=`, active `CODEOWNERS` lines); reported `UNKNOWN` OSS license warnings (`--strict` fails if `node_modules/` missing); required `@sha256:` for `docker://` actions and scanned `.github/actions/**`; expanded secret redaction (Valkey/Redis/HTTP URIs, `Basic`/`Cookie`, `github_pat_`, `ASIA`, logger regexes); hardened lockfile completeness and `sgconfig.yml` fail-closed; blocked IPv4-mapped IPv6 (`::ffff:`), numeric hosts, and redirect SSRF in TS/Go outbound scaffolds and gated `X-Forwarded-For` behind `TRUST_PROXY=true`.

### Changed
- **Anti-Overengineering Pruning & Meta-Repo Alignment (`ID-F-09`, `ID-F-10`, `ID-F-14`):** Eliminated duplicate AST+regex execution and deleted `deduplicateArchAgainstAst` (zero double-counting in `debt-budget.json`, single truncation hint); replaced all `#L<N>` anchors in `template/.harness/rules/*.yml` with stable section refs (`§`); derived `bin/lib/manifest.ts` directly from `template/manifest.json`; removed redundant `check:loc` in favor of `check:governance` across `package.json`, `release.yml`, and `AGENTS.md`; included `scripts/**/*.ts` in `tsconfig.json` and `knip.json`; removed `--strict` from `template/lefthook.yml` `pre-commit`; conditionalized Semgrep `p/golang` and pruned duplicate npm/Bun `bun audit` in template CI; aligned `setup-github-protection.sh` contexts with template CI job names and replaced duplicate `escalation-approval.yml` bash with a compact retrigger workflow; pruned redundant prose from `template/AGENTS.md`, `AGENT.md`, and `SA_BUILDER.md`.

## [1.5.2] - 2026-12-29

### Added
- **Multi-Engine Database Backup & Audit Policy (`--db-policy`, `--prod`, `scaffold --backup`):** Added `template/.harness/contracts/DATABASE_BACKUP.md`, static DB policy scanner (`bin/lib/db-policy.ts`), backup verification & DR drill scaffolder (`bin/lib/scaffold-backup.ts`), `--db postgresql|mysql|sqlite|mongodb|none` option in `init`/`install`, and `.harness/memory/prod-readiness.json` attestation checks (`dev-harness check --db-policy --prod`).
- **2 New Command-Injection `ast-grep` Rules (`29` total):** Added `no-command-injection.yml` (TypeScript/Bun) and `go-no-shell-exec.yml` (Go), plus DOM XSS (`no-unsafe-dom-html`) and stricter SQL/dynamic-exec rules.
- **Security Hardening & Gate 2B Production Safeguards:** Added CSRF Origin check, explicit CORS allowlist, production HSTS, SSRF outbound URL guard (`ValidateOutboundURL`), production DB TLS/non-superuser validation in TS/Go `env` scaffolds, recursive PII/credential URI redaction in logger, fail-closed SHA-256 governance lockfile anti-path-traversal, and engine-aware destructive SQL/trigger/`SECURITY DEFINER` checks.

## [1.5.1] - 2026-12-28

### Added
- **Level-Specific Kickoff Prompts & CLI (`dev-harness kickoff` + `.harness/kickoff/KICKOFF.md`):** Automatically deploys an editable, preserved (non-SHA-256-locked) level-specific kickoff prompt (`L1` Astro, `L2` SvelteKit/Bun/PG, `L3` Go+FE/AI) during `init`/`install` (with `0` cold-start or `harness_map.md` token overhead) and wires automatic discovery in `AGENT.md` (`BOOTSTRAP_PATH`) and `L1` slim router. Guides a 3-round discovery interview covering business rules, stack-neutral information flows, 6–12m future feature horizon, a mandatory Mermaid Information Flow Diagram approval gate (solid MVP vs dashed future seams), brownfield debt detection, and versioned `docs/IMPLEMENTATION_PLAN.md` generation before writing code.

## [1.5.0] - 2026-12-28

### Added
- **Decoupled Ecosystem Capability Manifest (`.harness/ecosystem.json`):** Separated volatile modern tool versions/idioms (Svelte 5.63 `{@attach}`, SvelteKit 3.7 `vite.config.ts` / `$app/tsconfig` / `@opentelemetry/api` / native CSP, Astro 5/6 `astro check` / `set:html`, Tailwind v4 `@theme`, Zod 4 `.trim().pipe(z.email())`, Drizzle 0.45+ `error.cause`, Vite 8 Rolldown, Go `golangci-lint` v2, and audited `trustedDependencies`) from immutable `STACK.md` / `ARCHITECTURE.md` invariants.
- **L1 Visual Audit Scaffold (`dev-harness scaffold --visual-audit` / `--level l1`):** Extended `scaffold` so Level 1 Astro and Level 3 Go+FE projects can generate the deterministic `scripts/visual-audit.ts` sensor (`@playwright/test` + `@axe-core/playwright` + real `PerformanceObserver` LCP/CLS/INP + genuine `reducedMotion` verification).
- **2 New `ast-grep` Rules (`27` total) & Expanded Coverage:** Added `no-ai-sdk-outside-layer10.yml` (blocks LLM SDK imports in `domain/` and `src/routes/`) and `go-no-unjustified-nolint.yml`; mapped `*.astro` in `.harness/sgconfig.yml` with Astro `set:html` XSS and `<style>` layout-thrash rules; extended Compact Module Mode (`modules/*/service.ts`) coverage across N+1, global cache, `Promise.all.map`, and repository hygiene checks; added `oxlint-disable` / `eslint-disable` suppression checks for `vite-plus`.
- **Weekly Ecosystem Canary CI (`.github/workflows/ecosystem-canary.yml`):** Automated smoke matrix verifying `init`, `scaffold`, `doctor`, `check --arch --strict --licenses`, and `sbom` against latest stable packages for L1, L2, and L3.

### Changed
- **Strict Harness Pinning & Floating-Ref Detection (`debt.ts`, `lifecycle-ops.ts`):** `checkHarnessVersionDrift` and `syncHarnessVersionPins` now audit `package.json`, `lefthook.yml`, and `.github/workflows/ci.yml` and fail/sync unpinned floating `github:alan-vidal/dev-harness` invocations.
- **Smart Zero-Downtime SQL Rule (`verify-diff.ts`, `scan-sql-secrets.ts`):** Standard `CREATE INDEX` is now permitted when `CREATE TABLE` occurs in the same migration file (compatible with `drizzle-kit` initial migrations), while pre-existing tables still require non-transactional `CREATE INDEX CONCURRENTLY`. Expanded SQL scanning to L3 Go migration paths.
- **Peer-Aware & Multi-Root `doctor` / `dep-freshness` / `supply-chain`:** `doctor` now parses `tsconfig.json` (all 5 strict flags + `extends`) and `biome.json` (verifying rule severity `!= "off"`) semantically via JSONC; `dep-freshness` distinguishes `peerDependencies`-constrained majors (`[INFO]`) and active `docs/STACK_ADJUSTMENT.md` exemptions from actionable upgrades and checks `go.mod` prereleases; `supply-chain` scans `node_modules/.bun/`, `bun.lock`, `frontend/node_modules`, and `go.mod` for complete SBOM/license checks and enforces an audited `trustedDependencies` allowlist (`@ast-grep/cli`, `esbuild`, `sharp`, `lefthook`, `@parcel/watcher`, `lightningcss`).
- **Upgraded Gate 2B Scaffolds (TS & Go) & Astro Frontmatter Split (`scan-ts.ts`):** Fixed `.astro` frontmatter server imports falsely flagged as client-side; upgraded TS Gate 2B (`Zod 4` `env.ts`, `DomainError`/`InfrastructureError`, Drizzle 0.45+ `error.cause` unwrapping in `pg-error.ts`, single-source `security-headers.ts` preserving SvelteKit 3 CSP, `@opentelemetry/api` `telemetry.ts`, `/healthz`, `DEFAULT` partition in `0000_audit_logs_partitioned.sql`) and Go Gate 2B (`config`, `auth`, `observability`, `middleware/security.go`, `0000` SQL, expanded `.golangci.yml` v2); parameterized `template/.github/workflows/ci.yml` across L1/L2/L3 and added L3 `gomod` + `frontend` entries to `.github/dependabot.yml`.
- **Modernized Sub-Agent Permissions, Contracts & Skill Friction Rules:** Updated `SA_BUILDER.md`, `SA2_DESIGN.md`, `SA3_DESIGN.md`, `STACK.md`, `ARCHITECTURE.md`, `DESIGN.md` (`ui-taste` -> `minimalist-ui`), `ui.md`, and `skill-audit.ts` for Svelte 5.63, SvelteKit 3.7, Astro 5/6, Tailwind v4, Zod 4, Vite 8, and L3 Go.

## [1.4.1] - 2026-12-26

### Added
- **Dependency Freshness & Latest-Stable Policy (`doctor` + `STACK.md`/`AGENT.md`/`SA_BUILDER.md`):**
  - Added `bin/lib/dep-freshness.ts` integrated into `dev-harness doctor`: flags prerelease dependencies (`alpha`/`beta`/`rc`/`canary`/`next`) in `package.json` offline and runs `bun outdated` (8s timeout, graceful offline skip) highlighting available `major` upgrades (e.g. `vite 6.x -> 8.x`).
  - Strengthened `template/.harness/contracts/STACK.md`, `template/.harness/AGENT.md`, and `template/.harness/prompts/SA_BUILDER.md` to require live resolution of the latest stable (non-beta) release via `bun add` / `bun create` (never hand-typing version ranges from LLM memory).

## [1.4.0] - 2026-12-24

### Added
- **Hybrid External Skill Admission Gate (`dev-harness skill-audit` + `SA_SKILL_AUDITOR`):**
  - Added `bin/lib/skill-audit.ts` (`0`-token deterministic pre-scanner for `.agents/skills/*/SKILL.md` and bundled scripts): blocks critical security risks (prompt injection overrides, `curl|sh`, `eval`, `git --no-verify`, `.harness/**`/`AGENTS.md` tampering directives, `.env` exfiltration, quarantined skills) and warns on contract friction (`npm`/`npx`, `db:push`, `@ts-ignore`, non-OSI Redis/Dragonfly, oversized `SKILL.md > 2,500` tokens, unapproved skills, and SHA-256 drift).
  - Added read-only on-demand sub-agent `template/.harness/prompts/SA_SKILL_AUDITOR.md` (invoked ONLY when installing/updating a skill; `0` cold-start tokens) to analyze semantic frictions, Day-2 risks, and propose preserved integration adapters for human approval.
  - Added preserved append-by-file SHA-256 adapters under `.harness/memory/skills/<slug>.adapter.md` (`<= 40` lines, managed via `dev-harness skill-audit --approve <slug> [--status approved|adapted|quarantined]`, surviving `dev-harness update` with 0 merge conflicts).
  - Integrated graduated skill security enforcement directly into `dev-harness check` (blocks critical security signals with `exit 1`; emits `[WARN]` for unapproved or SHA-256-drifted skills).

## [1.3.0] - 2026-12-24

### Added
- **1-Command Interactive Setup (`init` / `install`):**
  - Added `init` alias for `install` and a zero-dependency native Bun TTY wizard (`bin/lib/wizard.ts`) allowing developers to choose stack level (`L1`, `L2`, `L3`), optional IDE discovery shims (`1–5`, `all`, or `Enter` to skip), and optional Day-0 Gate 2B scaffolding (`ts` or `go`), then automatically running `map` and `doctor` in a single step (`bunx github:alan-vidal/dev-harness init`).
  - Added `--yes` / `-y` and `--scaffold` flags for non-interactive CI/scripted setup, and propagated `--level l2`/`l3` directly into `.harness/AGENT_STATE.md` (`stack_level`).
- **Post-Install IDE Shim Manager (`dev-harness ides`):**
  - Added `bin/lib/ides.ts` (`dev-harness ides [dir] [claude,gemini,copilot,cursor,windsurf|all|none]`, interactive menu in TTY when omitted) to add, switch, or remove IDE shims anytime after install while cleanly updating `.harness/manifest.lock.json` SHA-256 checksums.

### Changed
- Simplified `README.md` Quick Start and everyday recipes to use unpinned latest (`bunx github:alan-vidal/dev-harness init`) by default, reserving `#vX.Y.Z` for explicit version pinning while keeping deployed `lefthook.yml` and CI workflows auto-pinned to `v{{HARNESS_VERSION}}`.

## [1.2.1] - 2026-12-23

### Changed
- **Visual-First `README.md` Overhaul:** Rewrote `README.md` to reflect 100% of `v1.2.x` capabilities with 3 native GitHub Mermaid diagrams (5-lane triage decision tree, closed build/verification loops, and context economy + self-learning ladder), annotated manifest topology, L1/L2/L3 code anatomy, full CLI flag reference, empirically measured token economics (`~32,846` full template vs `1,770` L2/L3 cold-start / `519` L1 cold-start / `~909` surgical jump), stack swap guide, and honest applicability boundaries.

## [1.2.0] - 2026-12-23

### Added
- **Wave 1 — Boundary Hardening & Brownfield Ratchet (`FR-01`, `FR-03`, `FR-08`, `FR-11`):**
  - Included `astGrepIssues` (exact rule diagnostic count) inside `.harness/debt-budget.json` (`check --arch --snapshot-debt`, with explicit commit reminder before `verify-diff`) so brownfield repos with legacy `ast-grep` findings pass full CI while blocking any new AST regression.
  - Added `./src/pages/**/*.astro`, `./src/layouts/**/*.astro`, and `./src/components/**` to `SA3_DESIGN.md` `write_permissions` for Level 1 Astro projects.
  - Added static multi-tenant repository query isolation (`tenant_id`/`tenantId`/`withTenant`) and unbounded SQL `SELECT` (`LIMIT`/PK predicate) checks in `bin/lib/scan-ts-hygiene.ts`.
  - Extended `checkMemoryFreshness` and `checkUnprunedLessons` in `bin/lib/debt.ts` to inspect append-by-file `.harness/memory/decisions/*.md` (>50 files) and `.harness/memory/lessons/*.json` (>10 promoted).
  - Unified canonical 8-field lesson JSON schema validation between `check-integrity.ts` and `learn.ts` (`NR-01`) so `check` and `learn --prune` stay 100% aligned.
- **Wave 2 — Scale, Multi-Dev Ergonomics & High-Load TS Guards (`FR-02`, `FR-04`, `FR-05`, `FR-06`, `FR-09`, `FR-10`):**
  - Deployed slim L1 cold-start router (`bin/lib/l1-templates.ts`, `~515` tokens `<= 1,000`) on `install --level l1` / `update --level l1`, and recognized `vite-plus` declared in `package.json` (`bunx vp`) in `doctor --strict`.
  - Added append-by-file support for `.harness/memory/exemplars/*.md` and `shared/flags/registry.d/*.json` alongside legacy `EXEMPLARS.md` / `shared/flags/registry.json` to eliminate parallel-PR merge conflicts.
  - Added 3 high-load TypeScript `ast-grep` rules (`no-n-plus-one-loop-await.yml`, `no-server-global-mutable-cache.yml`, `no-unbounded-promise-all-map.yml`), webhook HMAC verification enforcement (`checkWebhookSecurity`), and conditional `i18n_enabled: true` UI literal detection (`checkI18nHygiene`) across `.svelte` and `.astro`.
  - Added compact `repo_map.md` rendering (>40 modules `<= 900` tokens), `dev-harness map --scope <slug>`, and non-code short-circuiting for `ast-grep` under `check --changed`.
- **Wave 3 — Go Level 3 Parity & Day-0 Resilience (`FR-07`):**
  - Added 5 native Go `ast-grep` rules (`go-no-fmt-print.yml`, `go-no-default-http-client.yml`, `go-no-naked-listen-and-serve.yml`, `go-no-unscoped-goroutine.yml`, `go-no-sql-concat.yml`) — 25 total AST rules while keeping `.agents/harness_map.md <= 700` tokens.
  - Expanded `bin/lib/scan-go.ts` to audit all `internal/**/*.go` (including `internal/workers/` and `internal/shared/`) and `cmd/**/*.go`.
  - Added `dev-harness scaffold --gate2b --level go` (`bin/lib/scaffold-go.ts`) generating structured `log/slog` JSON logger, `AppError`, `RunWithGracefulShutdown` (`ReadHeaderTimeout` + `SIGTERM`), `CircuitBreaker`/`DoWithRetry`, and `.golangci.yml`.

### Changed
- **Sub-Agent Graph & Zero-Token CLI Optimization:**
  - Wired `.agents/harness_map.md` line-range contract jumps and `dev-harness map --scope <slug>` directly into `SA_BUILDER.md` and `SA_AUDITOR.md`, and pruned mechanical AST-enforced items from `SA_AUDITOR.md` so `reasoning` tokens focus exclusively on semantic/business invariants.
  - Wired `dev-harness scaffold --gate2b [--level ts|go]` into `AGENT.md` Phase 2B, `dev-harness doctor --strict` into Phase 0, fast `check --arch --changed` into `SA_BUILDER.md`'s inner loop (`--strict` at DoD), `check --licenses` + `sbom` into Pre-Prod Gate, and updated memory pointers to `.harness/memory/exemplars/` and `.harness/memory/lessons/<slug>-<id>.json`.

## [1.1.0] - 2026-12-23

### Added
- **Deterministic L3 Harness Map (`.agents/harness_map.md`):**
  - Added `bin/lib/harness-map-parse.ts` and `bin/lib/harness-map.ts` integrated into `dev-harness map` (`--harness` for harness-only refresh, `--self` / auto-detected meta-repo CLI-to-template graph).
  - Extracts exact 1-based `Start-End` contract section line ranges (ignoring fenced code blocks), sub-agent phase/tier/write/deny/contract graphs from `.harness/prompts/*.md`, and grouped `ast-grep` + scoped memory rule catalogs within a `<= 700`-token budget (`655` tokens on `template/`, saving **~89.7%–90.4%** tokens on targeted Day-2 contract lookups).
  - Added explicit L3 on-demand **USE / SKIP** policies in `template/AGENTS.md` (51 lines `<= 60`), `template/.harness/AGENT.md`, and `template/.harness/AGENT_STATE.md` with `0` cold-start token overhead.

### Changed
- Upgraded pinned GitHub Actions across `.github/workflows/{ci,release}.yml` and `template/.github/workflows/ci.yml` to `actions/checkout` v7.0.1 (`3d3c42e...`) and `gitleaks/gitleaks-action` v3.0.0 (`e0c47f4...`) for native Node.js 24 compatibility.

## [1.0.0] - 2026-12-23

First General Availability (GA) release graduating `dev-harness` from solo-dev `v0.x` pre-release to a multi-team, multi-IDE, multi-OS, enterprise-hardened engineering governance platform (Waves 1–3 of the 10-Dimension Systemic Audit).

### BREAKING CHANGES
- **`verify-diff --approved-escalation <TICKET-ID>`:** Replaced bare boolean `--approved-escalation` with a required ticket ID (`INC-123`, `#42`, `SEC-9`, plus optional `--reason "..."`) that writes an immutable audit record under `.harness/memory/escalations/<ticket>.json`.
- **Zero-Conflict Multi-Dev Memory Topology:** Ephemeral per-developer session handoffs moved from Git-tracked `.harness/memory/CURRENT_HANDOFF.md` to gitignored `.agents/handoff.md` (automatically migrated during `dev-harness update`), and `AGENT_STATE.md` no longer stores volatile per-session `active_work`/`last_commit` fields. ADRs and lessons now use append-by-file directories (`.harness/memory/decisions/`, `.harness/memory/lessons/`) for zero parallel-PR merge conflicts (legacy `DECISIONS.md` and `lessons.jsonl` remain readable for backward compatibility).
- **SHA-256 Governance Integrity Lockfile:** `install` and `update` now generate `.harness/manifest.lock.json`; `dev-harness check` fails immediately on tampered `.harness/rules/**`, `.harness/contracts/**`, or `.harness/prompts/**`.

### Added
- **Wave 1 — Adversarial Hardening, Multi-IDE Shims & OS/Offline Portability:**
  - 2 new `ast-grep` anti-injection/exfiltration rules: `no-dynamic-code-exec.yml` (`eval`/`new Function`) and `no-global-process-escape.yml` (`globalThis.process` / `globalThis["process"]`) — 17 total AST rules.
  - Supply-chain `package.json` lifecycle script scanner (`preinstall`/`install`/`postinstall`/`prepare` shell download/RCE detection in `check --arch` and `verify-diff`), Untrusted Data Boundary policy in `AGENTS.md` and `WIKI_MEMORY.md`, and strictly pinned `@<TAG_OR_COMMIT_SHA>` skill commands in `DESIGN_CURATOR.md`.
  - Multi-IDE discovery shims (`--ides claude,gemini,copilot|all|none`) generating thin pointers for `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/dev-harness.mdc`, and `.windsurfrules`.
  - Cross-platform Windows `.exe`/`.cmd` binary resolution (`resolveLocalBin`), portable Bun-based hooks in `template/lefthook.yml` and `template/.github/workflows/ci.yml` (offline-first `node_modules/.bin`), and multi-OS CI matrix (`ubuntu-latest`, `macos-latest`, `windows-latest`, `oven/bun:1-alpine`).
- **Wave 2 — Multi-Dev Concurrency, `INCIDENT_PATH` & 0-Token Visual/CWV Sensor:**
  - Break-glass **`INCIDENT_PATH`** lane in `AGENTS.md` and `.harness/AGENT.md` with mandatory 72h post-mortem ADR & regression test closure.
  - `dev-harness map --wiki` to auto-generate `docs/wiki/index.md` deterministically (eliminating manual index/log merge conflicts), plus faster scoped `--changed` mode in `check`.
  - Deterministic `0`-token `scripts/visual-audit.ts` Playwright/CWV (`LCP`, `INP`, `CLS`, `reducedMotion`) sensor wired into `scaffold --gate2b` and `SA2_DESIGN.md`.
- **Wave 3 — Offline SBOM, OSS License Gate, Runtime Resilience & Versioned Lifecycle:**
  - Built-in offline **CycloneDX 1.5 SBOM** generator (`dev-harness sbom`) and transitive **OSS license gate** (`dev-harness check --licenses`, blocking `GPL`/`AGPL`/`SSPL`/`BSL`/`RSAL`).
  - Gate 2B runtime resilience & deep testing scaffolds: `shared/http/resilience.ts` (`fetchWithRetry` backoff+jitter + `CircuitBreaker`), `shared/http/shutdown.ts` (`SIGTERM`/`SIGINT` graceful shutdown), `tests/perf/smoke.k6.js` (`k6` SLO smoke gate), and PostgreSQL `BEFORE UPDATE OR DELETE` append-only trigger in `0000_audit_logs_partitioned.sql`.
  - Versioned `template/manifest.json` + `dev-harness update --dry-run`, automatic backup of local governance customizations to `.agents/harness-backups/`, clean rollback with automatic orphan cleanup, `v0.x -> v1.0.0` migrator, and `dev-harness uninstall [--dry-run] [--include-memory]`.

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
