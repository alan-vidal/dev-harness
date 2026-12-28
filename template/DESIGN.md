---
name: design-invariants-ssot
version: 1.2.0
role: Immutable contract for aesthetic invariants, brand identity, accessibility, and visual prohibitions
immutable_contract: true
last_updated: "2026-12-13"
status: "[Master Template / Draft | Approved - Immutable]"
project_name: "[Project Name]"
authority: "Immutable once approved - Read-only for all sub-agents and skills"
orchestrator: ./.harness/AGENT.md
curator: ./.harness/contracts/DESIGN_CURATOR.md
output_artifact: none (read-only after approval)
related_contracts:
  product: ./docs/PRD.md
  engineering: ./.harness/contracts/STACK.md
  design_brief: ./docs/DESIGN_BRIEF.md
gate_policy: block-phase-3-until-answered
subagent_orchestration: required
human_in_the_loop: required
conflict_resolution: pause-and-ask-human
escalation_tag: "[ESCALATION_REQUIRED]"
---

# Immutable design invariants contract (`DESIGN.md`)

This document is the Single Source of Truth (SSOT) for the project's **visual identity, accessibility, and aesthetic prohibitions**. Once approved by the user (`status: "Approved — Immutable"`), no sub-agent (`SA1`, `SA2`, `SA3`, `Builder`) or skill may edit it. Record any targeted, explicitly approved exception in `./docs/DESIGN_BRIEF.md`.

---

## 0. Initialization and gap resolution protocol (Pre-development / Pre-Phase 3)

> **Design blocking rule:** Before launching `./.harness/prompts/SA1_DESIGN.md` instances in **Phase 3**, the Orchestrator (`./.harness/AGENT.md`) and Curator (`./.harness/contracts/DESIGN_CURATOR.md`) must audit this document. If `status` is `"Master Template / Draft"` or any `[Fill in]` fields remain, do **not** start aesthetic divergence or write UI code.

### Mandatory procedure on gaps

1. **Detection and interview:** List all missing `[Fill in]` fields (Sections 1–4) and present the **Mandatory Questions** to the user in one structured block.
2. **Resolution options for the user:**
   - **Option A (Direct definition):** The user supplies brand guidelines (colors, typefaces, light/dark mode, references). Update `DESIGN.md`, set `status` to `"Approved — Immutable"`, and advance to Phase 3.
   - **Option B (Guided delegation to Phase 3):** If the project lacks a defined visual identity, the user authorizes the 3 instances of `SA1_DESIGN.md` to explore fields marked `[Delegated to SA1 in Phase 3]`. After choosing the winning proposal, consolidate the final invariants here and ask the human to lock `DESIGN.md` before opening **Gate 3**.
3. **Zero silent assumptions:** Never invent colors, fonts, or brand rules without explicit user confirmation.

---

## 1. Brand identity and domain references

### Mandatory questions (resolve before Phase 3)

1. What is the physical/cultural domain of the project, and what material or editorial reference should guide the aesthetic?
2. Is there an existing brand manual, logo, or graphic asset set that must be preserved?
3. What visual tone and density best fit the product?

### Project definition

- **Domain and material reference:** `[Fill in — e.g., Technical print editorial, aerospace instrumentation, artisan workshop; empty adjectives like "modern" or "clean" are prohibited]`
- **Existing brand assets:** `[Fill in — e.g., None (new identity) | SVG logo in ./public/brand/ + brand palette]`
- **Visual tone and base density:** `[Fill in — e.g., Editorial minimalist | High-clarity analytical | Sober transactional]`
- **Primary category(ies) (`DESIGN_CURATOR.md`):** `[Fill in — persuade | experience | operate | read | commerce]`

---

## 2. Typographic invariants and font rules

### Mandatory questions (resolve before Phase 3)

1. Are there mandatory corporate typefaces, or should the system select optimized open/local fonts?
2. Does the project require bilingual support (`i18n` in `./docs/PRD.md`) needing text-expansion tolerance?

### Project definition

- **Display / headings typeface:** `[Fill in — e.g., Instrument Serif / Geist Sans / Inter / Delegated to SA1 in Phase 3]`
- **Body / reading typeface:** `[Fill in — e.g., Inter / Source Sans 3 / System UI / Delegated to SA1 in Phase 3]`
- **Monospaced typeface (`font-mono`):** `[Fill in — e.g., JetBrains Mono / Geist Mono]`
- **Strict monospaced restriction:** Never use `font-mono` for decorative text, subtitles, badges, or buttons. Restrict `font-mono` exclusively to code blocks and aligned numeric figures (`tabular-nums`).
- **Typographic `i18n` resilience:** Ensure every text container, button, and navigation item tolerates up to `+30%` length variation across languages (e.g., English vs. Spanish) without broken truncation or overflow.

---

## 3. Color palette, surfaces, and Tailwind v4 CSS-first tokens (`@theme`)

### Mandatory questions (resolve before Phase 3)

1. Will the product run in **Light Mode**, **Dark Mode**, or **Dual (with toggle/system preference)**?
2. Are there mandatory brand colors (primary, accent, or prohibited colors)?

### Project definition

- **Color scheme:** `[Fill in — Light Only | Dark Only | Dual (Light/Dark)]`
- **Base semantic tokens:**
  - **Primary background (`--bg-canvas`):** `[Fill in — Hex/OKLCH or Delegated to SA1]`
  - **Elevated surface (`--bg-surface`):** `[Fill in — Hex/OKLCH or Delegated to SA1]`
  - **Primary text (`--text-primary`):** `[Fill in — Hex/OKLCH or Delegated to SA1]`
  - **Secondary text (`--text-muted`):** `[Fill in — Hex/OKLCH or Delegated to SA1]`
  - **Primary accent (`--accent-primary`):** `[Fill in — Hex/OKLCH or Delegated to SA1]`
  - **Semantic states (`success`, `warning`, `error`):** `[Fill in — Meeting WCAG AA contrast]`
- **Surface and depth treatment:**
  - Never apply indiscriminate stacked shadows or default *glassmorphism* (`backdrop-blur`).
  - Add borders and containers (`card`, `border`) only when they establish real semantic separation or functional hierarchy; favor negative space and typographic alignment.

---

## 4. Accessibility (A11y) and responsiveness invariants (audited by `SA2_DESIGN.md`)

- **Mandatory color contrast:** Minimum level **`[WCAG AA (default) | WCAG AAA]`**:
  - Normal text (`< 18px` regular or `< 14px` bold): minimum ratio **`4.5:1`** (`7.0:1` for AAA).
  - Large text and interactive control icons/borders: minimum ratio **`3.0:1`**.
  - Zero failures allowed in `contrast_failures` reported by `SA2_DESIGN.md`.
- **Mandatory viewports (`horizontal_overflow: 0`):** Zero horizontal scroll across all three Playwright-audited widths:
  1. **`375px`** (Compact mobile)
  2. **`768px`** (Portrait tablet)
  3. **`1440px`** (Standard desktop)
- **Keyboard navigation, states, and motion (GPU 60/120fps & A11y):**
  - Provide high-contrast visible focus (`focus-visible`) on every interactive element.
  - Implement explicit **empty (`empty`)**, **loading (`loading` via `CLS = 0` geometry-matched skeletons + crossfade)**, and **error (`error`)** states in every data or action flow, with gradual empty-state entrance (polished in Phase 5C with `emil-design-eng`).
  - **GPU-only & interruptible motion:** Animate exclusively GPU-composited properties (`transform`, `opacity`; never `top`/`left`/`width`/`height`). Keep animations state-driven and interruptible (zero input-locking timers).
  - **Real-time form feedback:** Show input requirements progressively while typing (`aria-describedby` + `aria-live="polite"`), always paired with server-side Zod validation.
  - Honor `@media (prefers-reduced-motion: reduce)` across all animations and transitions (verified by `SA2_DESIGN.md`).

---

## 5. Absolute prohibitions and anti-slop quotas (global ceiling)

`SA1_DESIGN.md`, `SA2_DESIGN.md`, and `SA3_DESIGN.md` audit these global invariants. When `./.harness/contracts/DESIGN_CURATOR.md` sets a stricter quota for a specific category (`persuade`, `experience`, `operate`, `read`, `commerce`), the stricter constraint in `./docs/DESIGN_BRIEF.md` prevails:

1. **Zero cliché AI heroes:** Never use the stereotypical layout (*eyebrow pill + centered headline + 2 buttons + 3-card grid*).
2. **Zero decorative mono fonts:** Never apply `font-mono` to headings, buttons, section labels, or *eyebrows*.
3. **Density and interaction ceiling:**
   - **Primary CTAs:** Maximum **1 primary CTA** visible per viewport.
   - **Badges and pills:** Absolute ceiling of **max 1 badge per item** (or **0 badges** in `experience` / `read` surfaces per `DESIGN_CURATOR.md`). Never use purely ornamental badges.
   - **Cognitive friction:** Maximum **1 main question or decision** per section.
4. **Asymmetry and spatial intentionality:** Avoid mechanical symmetric grids not justified by the data; favor editorial rhythm and progressive disclosure.

---

## 6. Conflict escalation protocol

If an `SA1_DESIGN.md` proposal, a skill recommendation (`ui-ux-pro-max`, `distill`, `quieter`, `minimalist-ui`), or a functional requirement in `./docs/PRD.md` conflicts with this contract, **halt the current phase** and emit this exact block flush-left:

[ESCALATION_REQUIRED]

- Type: DESIGN_MD_CONFLICT | BRAND_IDENTITY_GAP
- Affected Rule / Section: <Conflicting or incomplete section of DESIGN.md>
- Detail: <concise description of the tension or missing data>
- Options for the human: A) Strictly follow DESIGN.md | B) Authorize a targeted exception documented in docs/DESIGN_BRIEF.md | C) Update DESIGN.md and re-lock
  [/ESCALATION_REQUIRED]

---

## 7. Approval and immutability checklist (Pre-Phase 3)

- [ ] All `[Fill in]` fields in Sections 1–4 answered by the user (or explicitly delegated to Phase 3 with user authorization).
- [ ] Color scheme (Light / Dark / Dual) and contrast level (`WCAG AA` / `AAA`) confirmed.
- [ ] Surface category(ies) aligned with `./.harness/contracts/DESIGN_CURATOR.md` and `./docs/PRD.md` (including `i18n` support if applicable).
- [ ] Header `status` updated to `"Approved — Immutable"` before running `./.harness/prompts/SA1_DESIGN.md`.
