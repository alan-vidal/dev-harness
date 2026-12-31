# Contributing to `dev-harness`

## Prerequisites

- **Bun** (`>= 1.0.0`)
- **gitleaks** (for local Git history and staged secret checks)

## Local Verification Gate

Use the single unified command before opening a Pull Request:

```bash
bun install --frozen-lockfile
bun run hooks:install       # activates lefthook pre-commit & commit-msg hooks
bun run harness:check:fast  # fast inner loop (lint + typecheck + template check)
bun run harness:check       # full Definition of Done (lint, typecheck, knip, LOC, tests+coverage, template+licenses)
gitleaks git --redact --exit-code 1
```

## Coding & Governance Rules

- Follow Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `ci:`, `chore:`).
- Keep TypeScript strictly typed (`strict`, `noUncheckedIndexedAccess`, zero `any`, ASCII-only English comments).
- Keep functions focused (`<= 50 LOC`, cognitive complexity `<= 15`).
- Any change to `template/.harness/rules/*.yml` MUST be verified with real `@ast-grep/cli` execution in `tests/`.
- Never commit `.env`, credentials, or unpinned GitHub Actions (`uses:` must pin 40-char commit SHAs).
