---
name: scoped-rules-iam
layer: iam
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Security & IAM Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Mechanized rules live in `ast-grep` / `check --arch`.

- Resolve session identity once in Edge middleware (`src/hooks.server.ts`) into an immutable `ActorContext`.
- Verify resource ownership and tenant scope on every mutation (prevent IDOR beyond role/permission presence).
- Fail closed (`UnauthorizedError` 401 / `ForbiddenError` 403) whenever `ActorContext` is missing or lacks an explicit permission.
- Password recovery links: random token hashed in DB, TTL `<= 30m`, atomic single-use consumption, and session invalidation on reset.
- File uploads: enforce byte limit in Edge, verify real MIME via magic bytes (never trust filename/header), rename to UUID, store outside webroot.
