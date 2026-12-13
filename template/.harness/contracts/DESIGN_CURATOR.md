---
name: design-curator
version: 1.3.0
role: UX/UI direction orchestrator, design skill routing, and anti-monotony control
immutable_contract: ./DESIGN.md
output_artifact: ./docs/DESIGN_BRIEF.md
proposals_dir: ./.agents/design/
inspector_report: ./.agents/design-reports/inspector_report.md
orchestrator: ./.harness/AGENT.md
subagent_prompts:
  phase_3_divergence: ./.harness/prompts/SA1_DESIGN.md
  phase_5a_inspector: ./.harness/prompts/SA2_DESIGN.md
  phase_5b_pruner: ./.harness/prompts/SA3_DESIGN.md
skill_install_policy: allowlist-only-no-unverified-exec
runtime_policy: bun-only-no-npm-npx
subagent_orchestration: required
human_in_the_loop: required
conflict_resolution: pause-and-ask-human
supported_categories:
  - persuade
  - experience
  - operate
  - read
  - commerce
---

# `.harness/contracts/DESIGN_CURATOR.md`

## 1. Hierarchy contract and purpose

This document governs how agents select, install (exclusively with **Bun**), and orchestrate design skills to build distinct, minimalist interfaces free of generic patterns (*AI slop*).

1. **`./DESIGN.md` (Immutable after approval):** Holds global brand invariants, accessibility rules, and absolute prohibitions. If `[Fill in]` fields exist at the start of Phase 3, apply Section 0 of `./DESIGN.md` first to resolve them with the user (or record authorized delegation to `SA1`) and lock the file before opening Gate 3.
2. **`./.harness/contracts/DESIGN_CURATOR.md` (This document):** Defines category routing, non-overlap rules, sub-agent topology (`./.harness/prompts/SA1_DESIGN.md`, `SA2_DESIGN.md`, `SA3_DESIGN.md`), and quality control.
3. **`./docs/DESIGN_BRIEF.md` (`output_artifact` per project):** Generated in Phase 3 to define the aesthetic thesis, typography, palette, spatial rhythm, and unique visual quotas.

## 1.1 Human escalation and conflict resolution protocol

If a skill proposes a pattern that contradicts `./DESIGN.md`, or if critical context is missing:

1. **Halt the current phase** (do not write code or edit `./DESIGN.md`).
2. **Notify the human** in structured format: phase/skill involved, rule in `./DESIGN.md`, skill proposal, and options: **Option A** (Follow `./DESIGN.md`), **Option B** (Targeted exception recorded in `./docs/DESIGN_BRIEF.md`), or **Option C** (Authorize updating `./DESIGN.md`).
3. **Wait for an explicit answer** before resuming.

## 1.2 Contractual structure of `./docs/DESIGN_BRIEF.md` (5 mandatory sections)

Both `SA1` proposals and the final consolidated brief must complete all 5 sections strictly:

1. **Aesthetic thesis and material anchoring:** Visual metaphor grounded in the industry's physical/cultural domain (zero empty adjectives like "modern" or "clean").
2. **Typography and hierarchy:** Typographic scale, assigned fonts, and usage rules (`font-mono` restricted to `tabular-nums`/code).
3. **Color palette and surfaces:** Semantic colors, background/surface tokens, and verified contrast ratios.
4. **Spatial rhythm and layout:** Spacing system, density, grid, and responsive behavior (`375px`, `768px`, `1440px`).
5. **Visual quotas and anti-slop:** Strict limits on CTAs per viewport, maximum badge/pill quota, and prohibited components.

## 2. Secure skill installation protocol (Bun-exclusive)

Before Phase 3 (during Phase 2 of `./.harness/AGENT.md`), verify whether required skills exist in `.agents/skills/`. Mandatory rules:

- **Strict allowlist** + **Knowledge-Only Mode (`no-unverified-exec`)**.
- **Bun-exclusive runtime:** Run every installation command with **`bunx`** (never use `npx` or `npm`).

| Skill ID          | Authorized repository                  | Installation command (Bun-exclusive)                                                            | Execution policy                                       |
| :---------------- | :------------------------------------- | :---------------------------------------------------------------------------------------------- | :----------------------------------------------------- |
| `ui-ux-pro-max`   | `nextlevelbuilder/ui-ux-pro-max-skill` | `bunx skills add https://github.com/nextlevelbuilder/ui-ux-pro-max-skill --skill ui-ux-pro-max` | Safe (direct read)                                     |
| `frontend-design` | `anthropics/skills`                    | `bunx skills add https://github.com/anthropics/skills --skill frontend-design`                  | Safe (direct read)                                     |
| `minimalist-ui`   | `leonxlnx/taste-skill`                 | `bunx skills add https://github.com/leonxlnx/taste-skill --skill minimalist-ui`                 | Safe (direct read)                                     |
| `ui-taste`        | `uizze.sh`                             | `bunx skills add https://uizze.sh/`                                                             | Safe (no external MCP)                                 |
| `distill`         | `pbakaus/impeccable`                   | `bunx skills add https://github.com/pbakaus/impeccable --skill distill`                         | Safe (ignore binary launcher; use local context)       |
| `quieter`         | `pbakaus/impeccable`                   | `bunx skills add https://github.com/pbakaus/impeccable --skill quieter`                         | Safe (same criterion as `distill`)                     |
| `emil-design-eng` | `emilkowalski/skills`                  | `bunx skills add https://github.com/emilkowalski/skills --skill emil-design-eng`                | Review alerts before executing scripts; use `SKILL.md` |

## 3. Anti-overlap rules (mutually exclusive slots)

- **`SLOT_DISCOVERY`:** `ui-ux-pro-max` *(Phase 3 only)*.
- **`SLOT_COMPOSITION`:** Select exactly **ONE**: `frontend-design` **XOR** `minimalist-ui` **XOR** `ui-taste` *(Phase 4)*.
- **`SLOT_PRUNE`:** `distill` *(mandatory in Phase 5B, clean-context sub-agent)*.
- **`SLOT_DAMPEN`:** `quieter` *(conditional in Phase 5B when `SA2_DESIGN.md` sets `dampen_trigger: true`)*.
- **`SLOT_CRAFT`:** `emil-design-eng` *(Phase 5C only on surviving components)*.

## 4. Category routing matrix

| Category         | Typical surfaces      | `SLOT_DISCOVERY` | `SLOT_COMPOSITION` | `SLOT_PRUNE` / `SLOT_DAMPEN`                     | `SLOT_CRAFT`      | Maximum visual quota                                                       |
| :--------------- | :-------------------- | :--------------- | :----------------- | :----------------------------------------------- | :---------------- | :------------------------------------------------------------------------- |
| **`persuade`**   | Landings, product     | `ui-ux-pro-max`  | `frontend-design`  | `distill` / `quieter` (if strident)              | `emil-design-eng` | Max 1 primary CTA/viewport; max 1 badge total; 0 decorative `font-mono`    |
| **`experience`** | Portfolios, editorial | `ui-ux-pro-max`  | `frontend-design`  | `distill` / `quieter` (readability failure only) | `emil-design-eng` | 0 badges/pills; intentional asymmetry; 0 3-card grids                      |
| **`operate`**    | SaaS, dashboards      | `ui-ux-pro-max`  | `ui-taste`         | `distill` / `quieter` (if cluttered)             | `emil-design-eng` | `font-mono` only on `tabular-nums`; progressive disclosure                 |
| **`read`**       | Docs, technical blogs | `ui-ux-pro-max`  | `minimalist-ui`    | `distill` / `quieter` (recommended)              | `emil-design-eng` | 60–72ch width; `font-mono` only in code; 0 background decoration           |
| **`commerce`**   | Stores, catalogs      | `ui-ux-pro-max`  | `minimalist-ui`    | `distill` / `quieter` (if competing with product) | `emil-design-eng` | Product dominates 60% of viewport; max 1 tag/item                         |

## 5. Originality and anti-monotony protocol

1. **Physical/cultural domain anchoring:** Derive the aesthetic direction in `./docs/DESIGN_BRIEF.md` from the materiality of the client's industry, never from generic adjectives ("modern", "clean", "futuristic").
2. **Absolute prohibitions (reinforcing `./DESIGN.md`):** Zero decorative `font-mono`; zero cliché Hero (*eyebrow pill + centered headline + 2 buttons + 3 cards*); zero generic stacked shadows or default *glassmorphism*; maximum 1 user question per section.
3. **Minimum pruning rule:** Never ship an interface on its first draft; Phase 5B must record which elements were removed or merged.

## 6. Operational sequence and sub-agent orchestration (aligned with `./.harness/AGENT.md`)

- **Phase 3 (Aesthetic direction / divergence):** Classify the category and launch 3 parallel instances of `./.harness/prompts/SA1_DESIGN.md` (`{{LENS}}` = Editorial, Structural, and Material). Each instance writes its proposal to `./.agents/design/proposal_{{LENS}}.md`. As Curator, evaluate them against `./DESIGN.md` and consolidate the winner into **`./docs/DESIGN_BRIEF.md`**.
- **Phase 4 (Base construction):** Implement structure, tokens, and real components following `./DESIGN.md`, `./docs/DESIGN_BRIEF.md`, and the assigned visual slot (`SLOT_COMPOSITION`).
- **Phase 5 (Audit, pruning, and polish in clean context):**
  - **Phase 5A (Technical inspection — `./.harness/prompts/SA2_DESIGN.md`):** Render in Playwright via `bunx playwright` (`375px`, `768px`, `1440px`). Save screenshots to `./.agents/screenshots/` and write the quantitative report to `./.agents/design-reports/inspector_report.md`.
  - **Phase 5B (Minimalist pruning — `./.harness/prompts/SA3_DESIGN.md`):** Read `./.agents/design-reports/inspector_report.md` as mandatory input and run `distill` (20%–35% pruning of visual noise or superfluous copy without losing functionality), plus `quieter` if `SA2_DESIGN.md` sets `dampen_trigger: true`.
  - **Phase 5C (UI polish):** Apply `emil-design-eng` to surviving components and verify empty, loading, error, keyboard, and `prefers-reduced-motion` states.
