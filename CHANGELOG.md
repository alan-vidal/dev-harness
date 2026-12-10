# Changelog

All notable changes to `dev-harness` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-10 (Beta)

### Added
- Initial public beta release of `dev-harness`.
- Bun-exclusive CLI (`bin/cli.ts`) supporting `install` and `update` via `bunx github:alan-vidal/dev-harness`.
- Complete SSOT governance contracts under `template/`: `AGENT.md`, `STACK.md`, `ARCHITECTURE.md`, `DESIGN.md`, `DESIGN_CURATOR.md`, `PRD.md`, and `PRD_MODULO.md`.
- Clean-context sub-agent prompts under `template/.agents/prompts/`: `SA1_DESIGN.md`, `SA2_DESIGN.md`, `SA3_DESIGN.md`, and `SA_QA.md`.
- Tag-triggered GitHub Actions workflow (`.github/workflows/release.yml`) for automated GitHub Releases.
