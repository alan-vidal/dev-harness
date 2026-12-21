---
name: agent-hot-state
version: 2.0.0
memory_tier: L1-hot-state
max_lines: 120
updated_by: master-agent-orchestrator
last_updated: "[YYYY-MM-DD]"
project_name: "[Project Name]"
stack_level: "[uninitialized | L1 | L2 | L3]"
toolchain_profile: "[bun-biome | vite-plus]"
hosting_provider: "[pending-gate-2]"
i18n_enabled: false
i18n_languages: ["en"]
gates:
  gate_1_prd: pending
  gate_2_stack_hosting: pending
  gate_3_design_locked: pending
active_artifacts:
  design_brief: none
  stack_adjustment: none
  repo_map: ./.agents/repo_map.md
last_verdicts:
  arch_check: pending
  sa2_visual: pending
  sa_qa: pending
  sa_auditor: pending
---

# Project Hot State (`.harness/AGENT_STATE.md`)

> **Snapshot rule:** Overwrite in-place (never append history). Keep strictly <= 120 lines to protect cold-start token budgets.

## Active Modules & DAG

| Module Slug | Status | Spec | Public Facades | Depends On | Last Commit |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `[none yet]` | `pending` | `./docs/specs/` | `index.ts` | `[]` | `-` |

## Open Loop Failures / Escalations

- None.

## Memory Pointers (Load On Demand Only)

- **L2 Active Session Handoff:** `./.harness/memory/CURRENT_HANDOFF.md`
- **L3 Compact Decisions (ADRs):** `./.harness/memory/DECISIONS.md`
- **L3 Golden File Exemplars:** `./.harness/memory/EXEMPLARS.md`
- **L3 Domain Knowledge Wiki (On-Demand):** `./docs/wiki/index.md`
- **Self-Learning Inbox:** `./.harness/memory/lessons.jsonl`
- **Scoped Layer Rules:** `./.harness/memory/rules/{domain,persistence,ui,iam}.md`
