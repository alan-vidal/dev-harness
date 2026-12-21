---
name: scoped-rules-ui
layer: presentation
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Presentation (UI) Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Retire any rule once automated in Biome or `ast-grep`.

- Import client DTOs, helpers, and domain UI strictly from `$modules/<domain>/client` (`modules/<domain>/client.ts`); never import server facades in `.svelte` files.
- Always pair data-driven views with explicit `loading`, `empty`, and `error` states, and keep `.svelte` components `<= 400 LOC`.
- Reserve `font-mono` exclusively for code snippets and `tabular-nums` aligned figures.
- Every `<input>`, `<select>`, and icon-only button MUST have an associated `<label>` or descriptive `aria-label`.
