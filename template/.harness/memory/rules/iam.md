---
name: scoped-rules-iam
layer: iam
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Security & IAM Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Retire any rule once automated in Biome or `ast-grep`.

- Resolve session identity once in Edge middleware (`src/hooks.server.ts`) into an immutable `ActorContext`.
- Enforce ownership and RBAC checks inside `modules/<domain>/application/` use cases, never solely in UI visibility guards.
- Fail closed (`AuthError` 401/403) whenever `ActorContext` is missing or lacks an explicit permission.
