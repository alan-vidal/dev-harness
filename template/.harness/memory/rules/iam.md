---
name: scoped-rules-iam
layer: iam
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Security & IAM Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Retire any rule once automated in Biome or `ast-grep`.

- Resolve session identity once in Edge middleware (`src/hooks.server.ts`) into an immutable `ActorContext`.
- Enforce RBAC strictly via atomic permissions (`requirePermission(actor, "<mod>:<action>")` in `application/`, `hasPermission` in UI); never write hardcoded `roles.includes("admin")`.
- Fail closed (`UnauthorizedError` 401 / `ForbiddenError` 403) whenever `ActorContext` is missing or lacks an explicit permission.
- Validate all secrets fail-fast in `shared/config/env.ts` with zero hardcoded fallback values in production.
- Password recovery links: random token hashed in DB, TTL `<= 30m`, atomic single-use consumption, and session invalidation on reset.
- File uploads: enforce byte limit in Edge, verify real MIME via magic bytes (never trust filename/header), rename to UUID, store outside webroot.
