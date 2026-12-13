---
name: product-module-spec-template
version: 1.3.0
role: Mandatory template for modular functional specifications in docs/specs/<module>.md
last_updated: "2026-12-13"
status: "[Draft | In Review | Approved for Development]"
module_id: "[module-slug]"
delivery_phase: "[Phase 1 (MVP) | Phase 2 | Backlog]"
orchestrator: ./.harness/AGENT.md
parent_contract: ./docs/PRD.md
output_artifact: ./docs/specs/[module-slug].md
related_contracts:
  engineering: ./.harness/contracts/STACK.md
  stack_adjustment: ./docs/STACK_ADJUSTMENT.md
  architecture: ./.harness/contracts/ARCHITECTURE.md
  design_invariants: ./DESIGN.md
  design_curator: ./.harness/contracts/DESIGN_CURATOR.md
gate_policy: block-module-until-answered
subagent_orchestration: required
human_in_the_loop: required
conflict_resolution: pause-and-ask-human
---

# Module functional specification: `[Module Name]`

Copy this template to `docs/specs/[module-slug].md` and keep all 7 sections in order. Do not implement this module while unanswered questions remain.

## 1. Purpose, specific problem, and module scope

- **Single purpose:** `[Fill in]`
- **Specific problem and affected users:** `[Fill in]`
- **Module out of scope:** `[Fill in]`

## 2. Domain boundaries and inter-module contracts

| Relationship type    | Involved module  | What is exchanged       | Nature (direct call to public facade / Query or Command) |
| :------------------- | :--------------- | :---------------------- | :------------------------------------------------------- |
| **Own data**         | `This module`    | `[Own entities]`        | `Exclusive owner`                                        |
| **Exposes / consumes** | `[Other module]` | `[DTO or Zod contract]` | `[Direct Call to Public Facade: Query / Command]`      |

## 3. Actors and specific permissions

| Role (`./docs/PRD.md`) | Allowed actions | Scope restriction | Requires audit |
| :-------------- | :-------------- | :---------------- | :------------- |
| `[e.g., User]`  | `[Actions]`     | `[Own only]`      | `[Yes / No]`   |

## 4. Domain entities and state machine

- **Entities:** `[Name + key attributes]`
- **Transitions:** `[Source State -> Action -> Target State -> Rule]` *(or "Not applicable")*.

## 5. Detailed functional requirements (`[RF-MOD-001]`)

For each requirement, define: **Actor**, **Inputs/Outputs**, **Main Flow**, **Invariants**, **Edge Cases**, and **Acceptance Criteria (Given / When / Then)**.

## 6. Non-functional requirements and module integrations

- **Specific constraints (performance / security / fallback):** `[Fill in or "Inherits global rules from docs/PRD.md"]`

## 7. Module approval checklist

- [ ] Registered in `./docs/PRD.md`, clean boundaries, permissions/states defined, *Given/When/Then* criteria complete, and zero stack or aesthetic leakage.
