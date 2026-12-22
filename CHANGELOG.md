# Changelog

All notable changes to `dev-harness` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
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
