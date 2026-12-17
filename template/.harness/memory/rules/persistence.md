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
