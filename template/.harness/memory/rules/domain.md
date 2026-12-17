---
name: scoped-rules-domain
layer: domain
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Domain Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Retire any rule once automated in Biome or `ast-grep`.

- Model domain states with discriminated unions rather than optional boolean flags.
- Validate Value Object invariants inside factory functions (`createMoney`, `createEmail`) returning typed `DomainError`.
- Keep domain functions pure and deterministic; pass clocks (`now: Date`) and ID generators as parameters.
