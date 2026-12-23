---
name: product-module-spec-template
version: 2.0.0
role: Mandatory 7-section template for modular functional specifications in docs/specs/<module>.md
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
---

# Module Functional Specification: `[Module Name]`

Copy this template to `docs/specs/[module-slug].md` and preserve all 7 sections in order. Do not start `SA_BUILDER` while mandatory fields remain unanswered.

## 1. Purpose, Problem & Scope

- **Single purpose:** `[Fill in]`
- **Specific problem & affected users:** `[Fill in]`
- **Explicit out of scope:** `[Fill in]`

## 2. Domain Boundaries, Facades & Async Events

| Relationship Type | Involved Module / System | Contract Exchanged (DTO / Event) | Mechanism (`Query` / `Batch Query` / `Command` / `Async Event (Outbox)` / `External Adapter`) |
| :--- | :--- | :--- | :--- |
| **Own data** | `This module` | `[Own entities / tables]` | `Exclusive owner` |
| **Exposes / consumes** | `[Other module]` | `[Plain DTO or Zod schema]` | `[Query / Batch Query / Command]` |
| **Emits / subscribes** | `[Event bus / webhook]` | `[Typed Domain Event]` | `[Async Event (Outbox) / Webhook]` |

## 3. Actors, IAM & Audit Matrix

| Role (`./docs/PRD.md`) | Allowed Actions | Scope Restriction (`ActorContext`) | Audit Log Required |
| :--- | :--- | :--- | :--- |
| `[e.g., User]` | `[Actions]` | `[Own records / Tenant-scoped]` | `[Yes / No]` |

## 4. Domain Entities, State Machine & Error Modes

- **Entities & Value Objects:** `[Name + key attributes + invariants]`
- **State Transitions:** `[Source -> Action -> Target -> Guard]` *(or "Not applicable")*
- **Expected Domain Error Modes:** `[e.g., InsufficientBalance (DomainError 422), ForbiddenResource (AuthError 403)]`

## 5. Detailed Functional Requirements (`[RF-MOD-001]`)

For each requirement, specify: **Actor**, **Inputs/Outputs (Zod)**, **Main Flow**, **Invariants**, **Edge Cases / Negative Paths**, and **Acceptance Criteria (Given / When / Then)** for `SA_QA`.

## 6. Non-Functional Constraints, Cache, Integrations & AI Guardrails

- **Data Classification, Multi-Tenancy & Privacy Retention:** `[Classification: Public | Internal | Confidential | PII] | [Tenant-scoped RLS: Yes/No] | [Retention/TTL & deletion policy] | [PII fields redacted from audit_logs]`
- **Performance / Cache:** `[Cacheable: No | Cache-Aside | Materialized View] | [TTL + Invalidation trigger] | [Tenant/Private-scoped: Yes/No] | [Latency target or "Inherits docs/PRD.md"]`
- **External Integrations / Webhooks:** `[Retry, timeout, idempotency key, fallback]` *(or "None")*
- **AI / LLM Guardrails (if applicable):** `[Model port, Zod output schema, fallback, token budget]` *(or "Not applicable")*

## 7. Module Approval Checklist

- [ ] Registered in `./docs/PRD.md` Module Map.
- [ ] Clean boundaries (sync queries vs. async events) and DAG verified.
- [ ] IAM rules (`ActorContext`), state transitions, error modes, and *Given/When/Then* criteria complete.
- [ ] Data classification, tenant RLS scope, PII retention/redaction, and reversible migration plan documented.
- [ ] Zero stack or aesthetic leakage.
