# `dev-harness` Meta-Repo Agent Entry Point (`AGENTS.md`)

Concise router for AI agents maintaining `dev-harness` itself (`bin/`, `template/`, `tests/`).

## 1. Repository Layout

- `bin/cli.ts` & `bin/lib/*.ts`: Bun-exclusive CLI runtime, scanners, scaffolders, and governance checks.
- `template/`: Distributable harness copied to target projects (`manifest.json` is the SSOT file list).
- `tests/*.test.ts`: Unit, CLI, security, and meta-verification suites (`bun test --coverage`).
- `.github/`: CI, release, canary workflows, Dependabot, and `CODEOWNERS`.

## 2. Unbreakable Meta-Repo Invariants

1. **Bun-only:** Use `bun` / `bunx`; never invoke `npm`, `npx`, `yarn`, or `pnpm`.
2. **File & Function Budgets:** Every `bin/cli.ts` and `bin/lib/*.ts` file MUST stay `<= 500 LOC` (`bun run check:governance`). Keep functions focused (`<= 50 LOC` logic, cognitive complexity `<= 15`).
3. **Strict Types & Language:** `strict` + `noUncheckedIndexedAccess`, zero `any`, `console.*` allowed only in CLI runtime/scripts (`bin/cli.ts`, `bin/lib/**/*.ts`, `scripts/**/*.ts`) and disallowed in tests, English identifiers, ASCII-only English comments.
4. **Manifest Parity:** Whenever adding or removing files in `template/`, update `template/manifest.json` (`bin/lib/manifest.ts` reads it directly as the single SSOT).
5. **Template Token Budgets:** Keep `template/AGENTS.md <= 60` lines, target cold-start `<= 2000` tokens, and target project `.agents/harness_map.md <= 700` tokens (`--self` meta-repo map is informational).
6. **AST Rule Verification:** Every rule in `template/.harness/rules/*.yml` MUST include `note:` (section refs `§`, zero brittle `#L<N>` anchors) and be validated with real `@ast-grep/cli` execution in `tests/`.
7. **Supply Chain & Actions:** Pin every external GitHub Action `uses:` to a 40-char commit SHA (and `docker://` to `@sha256:`). Never commit `.env` or secrets.
8. **Human Gate for Control Plane:** Any change to `.github/`, `bin/`, `scripts/`, `template/`, `bunfig.toml`, `.gitleaks.toml`, or `knip.json` requires maintainer review (`CODEOWNERS`).

## 3. Verification Commands

- **Fast loop (inner iteration):** `bun run harness:check:fast` (`lint` + `typecheck` + `check:template`)
- **Full Definition of Done:** `bun run harness:check` (`lint` + `typecheck` + `knip` + `check:governance` + `bun test --coverage` + `check template --arch --strict --licenses`)
- **Git hooks:** `bun run hooks:install` (installs `lefthook.yml`)
- **Further reading:** [CONTRIBUTING.md](./CONTRIBUTING.md), [SECURITY.md](./SECURITY.md)
