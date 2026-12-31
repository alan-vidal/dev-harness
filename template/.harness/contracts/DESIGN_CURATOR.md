---
name: design-curator
version: 2.0.0
role: UX/UI direction orchestrator, design skill routing, anti-monotony control, and closed visual verification loop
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
supported_categories:
  - persuade
  - experience
  - operate
  - read
  - commerce
---

# UX/UI Curator & Visual Loop Contract (`.harness/contracts/DESIGN_CURATOR.md`)

Governs aesthetic direction, Bun-exclusive design skills, anti-slop quotas, and the closed visual audit loop. **Lazy-load rule:** Load this contract ONLY when the task touches the `Presentation (UI)` layer.

---

## 1. Document Hierarchy & Conflict Protocol

1. **`./DESIGN.md` (Immutable after approval):** Global brand invariants, contrast, A11y, and absolute prohibitions. Resolve `[Fill in]` gaps via Section 0 before Gate 3.
2. **`./.harness/contracts/DESIGN_CURATOR.md` (This file):** Category routing, exclusive skill slots, and visual verification loop.
3. **`./docs/DESIGN_BRIEF.md` (Generated in `BOOTSTRAP_PATH` Phase 3):** Project aesthetic thesis, typography, color tokens, spatial rhythm, and visual quotas.

**5 Mandatory Sections of `./docs/DESIGN_BRIEF.md`:**
1. Aesthetic thesis & material anchoring (industry reference; zero vague adjectives like "modern" or "clean").
2. Typography & hierarchy (`font-mono` restricted strictly to code and `tabular-nums`).
3. Color palette & surfaces (semantic tokens + verified WCAG contrast ratios).
4. Spatial rhythm & responsive layout (`375px`, `768px`, `1440px`).
5. Visual quotas & anti-slop limits (max CTAs/viewport, max badges/pills, prohibited clichés).

**Escalation:** On any contradiction with `./DESIGN.md`, HALT and present Options **A** (Follow `DESIGN.md`), **B** (Targeted exception in `DESIGN_BRIEF.md`), or **C** (Update & re-lock `DESIGN.md`).

---

## 2. Design Skills Allowlist (Bun-Exclusive & Strictly Pinned)

Verify in gitignored `.agents/skills/` (staging) during Phase 2, audit via `dev-harness skill-audit`, then promote approved skills to PR/CI-tracked `.harness/skills/`; install exclusively via `bunx skills add` pinned to an **immutable release tag or 40-char commit SHA** (`@<TAG_OR_COMMIT_SHA>`) under `no-unverified-exec` (never install from unpinned floating branches or unverified third-party domains):

| Skill ID | Authorized Repository | Pinned Install Command (`bunx`) |
| :--- | :--- | :--- |
| `ui-ux-pro-max` | `nextlevelbuilder/ui-ux-pro-max-skill` | `bunx skills add https://github.com/nextlevelbuilder/ui-ux-pro-max-skill@<TAG_OR_COMMIT_SHA> --skill ui-ux-pro-max` |
| `frontend-design` | `anthropics/skills` | `bunx skills add https://github.com/anthropics/skills@<TAG_OR_COMMIT_SHA> --skill frontend-design` |
| `minimalist-ui` | `leonxlnx/taste-skill` | `bunx skills add https://github.com/leonxlnx/taste-skill@<TAG_OR_COMMIT_SHA> --skill minimalist-ui` |
| `distill` | `pbakaus/impeccable` | `bunx skills add https://github.com/pbakaus/impeccable@<TAG_OR_COMMIT_SHA> --skill distill` |
| `quieter` | `pbakaus/impeccable` | `bunx skills add https://github.com/pbakaus/impeccable@<TAG_OR_COMMIT_SHA> --skill quieter` |
| `emil-design-eng` | `emilkowalski/skills` | `bunx skills add https://github.com/emilkowalski/skills@<TAG_OR_COMMIT_SHA> --skill emil-design-eng` |

---

## 3. Mutually Exclusive Skill Slots & Category Routing

- `SLOT_DISCOVERY`: `ui-ux-pro-max` *(Phase 3 `BOOTSTRAP_PATH` only)*
- `SLOT_COMPOSITION`: Exactly ONE (`frontend-design` **XOR** `minimalist-ui`)
- `SLOT_PRUNE` / `SLOT_DAMPEN`: `distill` + conditional `quieter` *(if `SA2` sets `dampen_trigger: true`)*
- `SLOT_CRAFT`: `emil-design-eng` *(Phase 5C on surviving UI components)*

| Category | Typical Surfaces | `SLOT_COMPOSITION` | `SLOT_DAMPEN` Trigger | Visual Quota Ceiling |
| :--- | :--- | :--- | :--- | :--- |
| **`persuade`** | Landings, product | `frontend-design` | If strident | Max 1 primary CTA/viewport; max 1 badge total; 0 decorative `font-mono` |
| **`experience`** | Portfolios, editorial | `frontend-design` | Readability failure only | 0 badges/pills; intentional asymmetry; 0 3-card grids |
| **`operate`** | SaaS, dashboards | `minimalist-ui` | If cluttered | `font-mono` only on `tabular-nums`; progressive disclosure |
| **`read`** | Docs, technical blogs | `minimalist-ui` | Recommended | 60–72ch width; `font-mono` only in code; 0 background decoration |
| **`commerce`** | Stores, catalogs | `minimalist-ui` | If competing with product | Product dominates 60% viewport; max 1 tag/item |

---

## 4. Lane-Aware Operational Sequence & Closed Visual Loop

1. **Phase 3 (`BOOTSTRAP_PATH` only):** Run 3 parallel instances of `./.harness/prompts/SA1_DESIGN.md` (`Editorial`, `Structural`, `Material`) -> consolidate into `./docs/DESIGN_BRIEF.md`. **In `MODULE_PATH`**, reuse the locked `./docs/DESIGN_BRIEF.md` directly and skip `SA1_DESIGN`.
2. **Phase 4 (Build):** Implement UI strictly under `DESIGN.md`, `DESIGN_BRIEF.md`, and `SLOT_COMPOSITION`.
3. **Phase 5A–5B (Closed Visual Loop, `max_loop_iterations: 2`, Delta Routes Only):**
   - Run `./.harness/prompts/SA2_DESIGN.md` **only on changed/new routes** (`375px`, `768px`, `1440px`) with deterministic `@axe-core/playwright` WCAG 2.2 AA assertions -> compact metrics in `./.agents/design-reports/inspector_report.md`.
   - Run `./.harness/prompts/SA3_DESIGN.md` (scoped strictly to UI files) to prune 20%–35% visual noise (plus `quieter` if `dampen_trigger: true`).
   - **Close the loop:** Re-run `SA2_DESIGN.md` on pruned routes to confirm `horizontal_overflow: 0`, `contrast_failures: 0`, and zero regressions. If still failing after 2 cycles, emit `[ESCALATION_REQUIRED]`.
4. **Phase 5C (Polish):** Apply `emil-design-eng` to surviving components and verify empty, loading, error, keyboard focus, and `prefers-reduced-motion` states.
