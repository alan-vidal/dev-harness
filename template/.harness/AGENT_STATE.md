---
name: agent-hot-state
version: 3.0.0
memory_tier: L1-hot-state
max_lines: 120
updated_by: master-agent-orchestrator
project_name: "[Project Name]"
stack_level: "[uninitialized | L1 | L2 | L3]"
toolchain_profile: "[bun-biome | vite-plus]"
database_engine: "postgresql" # postgresql | mysql | sqlite | mongodb | none
hosting_provider: "[pending-gate-2]"
i18n_enabled: false
i18n_languages: ["en"]
multitenancy: false
gates:
  gate_1_prd: pending
  gate_2_stack_hosting: pending
  gate_2b_foundations: pending
  gate_3_design_locked: pending
  gate_ci_first_run: pending
active_artifacts:
  design_brief: none
  stack_adjustment: none
  repo_map: ./.agents/repo_map.md
---

# Project Structural State (`.harness/AGENT_STATE.md`)

> **Zero-Conflict Rule (Multi-Dev / Multi-Agent):** Store ONLY slow-changing structural project configuration here (`stack_level`, `toolchain_profile`, `gates`, `multitenancy`). **Never** record per-developer active branch, last commit, or ephemeral session notes in this file — keep personal session checkpoints in gitignored `./.agents/handoff.md` so parallel PRs produce **zero merge conflicts**.

## Memory Pointers (Load On Demand Only)

- **Auto-Generated Module, Route & Wiki Index:** `./.agents/repo_map.md` (`dev-harness map`)
- **Auto-Generated Harness Line-Range Jump Index (L3 on-demand):** `./.agents/harness_map.md` (`dev-harness map --harness`)
- **L2 Local Session Handoff (gitignored):** `./.agents/handoff.md`
- **L3 Append-By-File ADRs (zero conflicts):** `./.harness/memory/decisions/` (1 file per ADR; legacy archive in `DECISIONS.md`)
- **L3 Append-By-File Lessons (zero conflicts):** `./.harness/memory/lessons/` (aggregated by `dev-harness learn`; legacy `lessons.jsonl` supported)
- **L3 Audit Trail of Escalations:** `./.harness/memory/escalations/` (written by `verify-diff --approved-escalation <TICKET-ID>`)
- **L3 Golden File Exemplars (append-by-file):** `./.harness/memory/exemplars/` (legacy `EXEMPLARS.md` supported)
- **L3 Domain Knowledge Wiki (On-Demand):** `./docs/wiki/index.md` (`dev-harness map --wiki`)
- **Scoped Layer Rules:** `./.harness/memory/rules/{domain,persistence,ui,iam}.md`
