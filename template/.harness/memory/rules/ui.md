---
name: scoped-rules-ui
layer: presentation
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Presentation (UI) Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Retire any rule once automated in Biome or `ast-grep`.

- Import client DTOs, helpers, and domain UI strictly from `$modules/<domain>/client` (`modules/<domain>/client.ts`); never import server facades in `.svelte` files.
- Use Svelte 5 Runes and Attachments (`{@attach ...}` / `fromAction`) instead of deprecated `use:` actions; in Astro, sanitize `set:html` explicitly with `sanitizeHtml`/`DOMPurify`.
- Always pair data-driven views with explicit `loading` (`CLS = 0` skeletons), `empty` (gradual fade-in), and `error` states, and keep `.svelte` components `<= 400 LOC`.
- Animate exclusively GPU-composited properties (`transform`, `opacity`), keep transitions interruptible, and honor `prefers-reduced-motion: reduce`.
- Provide real-time non-intrusive form feedback (`aria-describedby`, `aria-live="polite"`) and `hold to confirm` or toast `Undo` (with keyboard equivalent) for destructive actions.
- Reserve `font-mono` exclusively for code snippets and `tabular-nums` aligned figures; every `<input>`, `<select>`, and icon-only button MUST have a `<label>` or `aria-label`.
