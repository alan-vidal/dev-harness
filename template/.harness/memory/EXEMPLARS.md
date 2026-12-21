---
name: golden-code-exemplars
version: 2.0.0
memory_tier: L3-semantic-on-demand
role: Single-line pointers to verified real files representing the gold standard per architectural layer
---

# Golden Code Exemplars (`.harness/memory/EXEMPLARS.md`)

> **Rule:** Point `SA_BUILDER` to one real, verified file per layer instead of writing multi-paragraph style prose. Update after a module passes `SA_AUDITOR` + `SA_QA`.

| Layer | Golden Reference File | Key Pattern Demonstrated |
| :--- | :--- | :--- |
| **Presentation (UI)** | `[pending first verified module]` | Accessible Svelte 5 Runes + `$modules/<d>/client` barrel |
| **Application / Controller** | `[pending first verified module]` | Thin Zod adapter + `requirePermission` + repo DI + `guarded()`/`runAction()` |
| **Domain** | `[pending first verified module]` | Pure entities, Value Objects, zero infra imports |
| **Persistence** | `[pending first verified module]` | Parameterized Drizzle/`sqlc` repo + local transaction + batch `getByIds` |
| **Integration / Events** | `[pending first verified module]` | Typed event emission / idempotent webhook adapter |
| **Intelligence / AI** | `[pending if applicable]` | Isolated LLM port + Zod output validation + fallback |
