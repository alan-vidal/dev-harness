---
name: scoped-rules-ui
layer: presentation
max_lines: 50
max_bullets: 15
---

# Scoped Heuristics: Presentation (UI) Layer

> **Budget:** Max 15 concise bullets (<= 50 lines). Mechanized rules live in `ast-grep` / `check --arch`.

- Use Svelte 5 Runes and Attachments (`{@attach ...}` / `fromAction`) instead of deprecated `use:` actions.
- Always pair data-driven views with explicit `loading` (`CLS = 0` skeletons), `empty` (gradual fade-in), and `error` states.
- Provide real-time non-intrusive form feedback (`aria-describedby`, `aria-live="polite"`) and `hold to confirm` or toast `Undo` (with keyboard equivalent) for destructive actions.
- Reserve `font-mono` exclusively for code snippets and `tabular-nums` aligned figures; every `<input>`, `<select>`, and icon-only button MUST have a `<label>` or `aria-label`.
