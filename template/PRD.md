---
name: product-requirements-master
version: 1.5.0
role: Single source of truth (SSOT) for functional definition, business rules, global scope, and modular product expansion
last_updated: "2026-12-03"
status: "Master Template / Draft"
project_name: "[Project Name]"
stack_level: "[Level 1 | Level 2 | Level 3 — Define per STACK.md]"
hosting_service: "[To be confirmed with user in Phase 2]"
i18n_languages: "[e.g., en (default), es | en only]"
orchestrator: ./AGENT.md
module_template: ./PRD_MODULO.md
output_artifact: ./docs/specs/
related_contracts:
  engineering: ./STACK.md
  stack_adjustment: ./STACK_ADJUSTMENT.md
  architecture: ./ARCHITECTURE.md
  design_invariants: ./DESIGN.md
  design_curator: ./DESIGN_CURATOR.md
  qa_verifier: ./.agents/prompts/SA_QA.md
gate_policy: block-development-until-answered
subagent_orchestration: required
human_in_the_loop: required
conflict_resolution: pause-and-ask-human
tags:
  - prd
  - prd_modulo
  - product
  - requirements
  - i18n
  - hybrid-architecture
  - modular-monolith
---

# Master product requirements document (`PRD.md`)

This document is the single source of truth (SSOT) for the software's **functional and business definition**.

> **Blocking rule (Gate 1):** Do not begin writing code while mandatory questions remain unanswered in `PRD.md` or in `docs/specs/<module>.md`.

> **Document boundary:** `PRD.md` defines the **what** and the **why**. Engineering lives in `STACK.md` (and `STACK_ADJUSTMENT.md` if applicable). Aesthetics live in `DESIGN.md` and `DESIGN_CURATOR.md`. Black-box E2E functional verification runs under `SA_QA.md`.

## 1. Hybrid model and mandatory template (`PRD_MODULO.md`)

- **Consolidated mode (Level 1 / small MVP):** Keep the entire specification inside `PRD.md`.
- **Hybrid mode (Level 2 / Level 3):** Keep the global vision in `PRD.md`, and extract complex modules to `docs/specs/<module>.md` by copying **`PRD_MODULO.md`** verbatim (preserving all 7 sections in order and its own gate lock).

## 2. Executive summary, problem, and scope

### Mandatory questions

1. **Problem (mandatory structure):** (a) Problem description, (b) Affected users, (c) Why it is genuinely a difficulty.
2. **Value proposition and success metrics.**
3. **Out of scope.**

### Project definition

- **Problem description:** `[Fill in]`
- **Affected users:** `[Fill in]`
- **Why it is genuinely a difficulty:** `[Fill in]`
- **Value proposition and metrics:** `[Fill in]`
- **Explicit out of scope:** `[Fill in]`

## 3. Actors, roles, and RBAC matrix

- **Mandatory questions:** User types, access control (RBAC), critical restrictions, and multitenancy.

| Role / actor   | Description          | Can read     | Can create / edit | Can delete / administer |
| :------------- | :------------------- | :----------- | :---------------- | :---------------------- |
| `[e.g., User]` | Authenticated client | `[Own data]` | `[Own profile]`   | `[Own records]`         |

## 4. Ubiquitous language and module map

- **Glossary:** `[Term]` -> `[Exact definition]`

| Domain module  | Primary responsibility      | Priority | Specification location                     |
| :------------- | :-------------------------- | :------- | :----------------------------------------- |
| `[e.g., auth]` | Registration, session, roles | MVP     | `docs/specs/auth.md` (via `PRD_MODULO.md`) |

## 5. Functional requirements (`[RF-001]`)

For each MVP requirement, define: **Module**, **Actor**, **Main Flow**, **Business Rules**, **Edge Cases**, and **Acceptance Criteria (Given / When / Then)** as direct input for `SA_QA.md`.

## 6. Non-functional requirements, `i18n`, hosting, and stack classification

- **Resulting stack level (`STACK.md`):** `[Level 1 | Level 2 | Level 3 + justification]`
- **Languages and internationalization (`i18n`):** `[Specify default language and whether bilingual/multilingual support is required]`
- **Planned hosting service:** `[Ask and confirm with the user in Phase 2 according to stack level]`
- **Concurrency, security, and devices:** `[Fill in]`

## 7. External integrations and delivery phases

- **Integrations:** Specify required capability, data flow, and fallback without dictating a technical library.
- **Phases:** Separate **Phase 1 (MVP)**, **Phase 2**, and **Backlog** explicitly.

## 8. Approval checklist (Definition of Ready)

- [ ] Structured problem (3 parts), metrics, and Out of Scope defined.
- [ ] RBAC matrix, glossary, and Module Map completed.
- [ ] All files in `docs/specs/` comply with `PRD_MODULO.md`.
- [ ] MVP requirements include *Given / When / Then* criteria verifiable by `SA_QA.md`.
- [ ] `STACK.md` level and internationalization (`i18n`) defined (hosting destination formally delegated to the Hosting Guardrail in Gate 2 / Phase 2).
