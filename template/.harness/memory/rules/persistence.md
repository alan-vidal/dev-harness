---
name: scoped-rules-persistence
layer: persistence
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Persistence Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Mechanized rules live in `ast-grep` / `check --arch`.

- Expose batch read helpers (`getByIds(ids)`) on module facades to prevent N+1 loops during cross-module DTO composition.
- Always map ORM rows to plain DTOs or domain entities inside `repository.ts`; never leak ORM instances upward.
- Include explicit cursor/limit pagination on every list query and register new DB constraints in `shared/errors/pg-error.ts`.
- Keep concurrent queries per request `<= Math.floor(pool.max / 2)` and write audit entries into `schema_core.audit_logs` within the same transaction.
- Use covering indexes (`CREATE INDEX ... INCLUDE (...)`) for hot read-only queries and `REFRESH MATERIALIZED VIEW CONCURRENTLY` for approved analytical views.
