# Changelog

All notable changes to `dev-harness` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Canonical 11-layer architecture mapping in `ARCHITECTURE.md` with Split Barrel Rule (`index.ts` server-only vs. `ui/index.ts` client-only), micro/macro dependency rules, `ActorContext` (IAM), typed error taxonomy, async events/outbox, and AI isolation.
- Three-lane layer-aware triage (`FAST_PATH`, `MODULE_PATH`, `BOOTSTRAP_PATH`) with lazy context loading and `recommended_model_tier` across all sub-agents.
- New sub-agent prompts: `SA_BUILDER.md` (Layer Impact Manifest + Inner Loop) and `SA_AUDITOR.md` (read-only diff/arch auditor running in parallel with `SA_QA`).
- Structured L1–L3 memory hierarchy (`AGENT_STATE.md`, `CURRENT_HANDOFF.md`, `DECISIONS.md`, `EXEMPLARS.md`, `lessons.jsonl`, scoped `memory/rules/*.md`) and deterministic `ast-grep` rules (`.harness/rules/`).
- Modular Bun CLI (`bin/lib/*`) adding `check --arch`, token/line budget guardrails, `map`, `doctor`, and `learn` commands, plus automated `bun test` suite under `tests/cli.test.ts`.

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
