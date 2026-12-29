---
name: scoped-rules-persistence
layer: persistence
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Persistence Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Retire any rule once automated in Biome or `ast-grep`.

- Expose batch read helpers (`getByIds(ids)`) on module facades to prevent N+1 loops during cross-module DTO composition.
- Always map ORM rows to plain DTOs or domain entities inside `repository.ts`; never leak ORM instances upward.
- Include explicit cursor/limit pagination on every list query; never run unbounded `SELECT *` queries.
- Declare a B-Tree index on every internal `FOREIGN KEY`, use `jsonb` (never `text`), and `bigint` for append-only tables.
- Put all tables, SQL views, and `EXCLUDE` constraints in formal migrations (never `db:push`); register new constraints in `shared/errors/pg-error.ts`.
- Keep concurrent queries per request `<= Math.floor(pool.max / 2)` and write audit entries into `schema_core.audit_logs` within the same transaction.
- Use covering indexes (`CREATE INDEX ... INCLUDE (...)`) for hot read-only queries and `REFRESH MATERIALIZED VIEW CONCURRENTLY` for approved analytical views.
- Fix `SET search_path = ''` on all PostgreSQL functions/triggers and follow `DATABASE_BACKUP.md` (3-role split, engine-adapted backups, DSAR restore safety).
