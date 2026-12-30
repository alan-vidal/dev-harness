---
name: compact-architecture-decisions
version: 2.0.0
memory_tier: L3-semantic-on-demand
role: Compact 5-line Architecture Decision Records (ADRs) to prevent re-debating settled choices
---

# Compact Architecture Decisions (`.harness/memory/DECISIONS.md`)

> **Format:** Keep each ADR to 5 lines max. Load on demand only when touching related modules.

<!-- Example:
## ADR-001: Use PostgreSQL Outbox for Billing Events
- **Date:** 2026-12-17 | **Status:** Accepted | **Layers:** Events, Persistence
- **Decision:** Persist domain events in `billing_outbox` inside the local transaction.
- **Reason:** Prevents split-brain between `orders` and `billing` without distributed transactions.
- **Trade-offs:** Adds eventual consistency delay; rejected synchronous cross-module command chaining.
- **Files:** `shared/events/outbox.ts`, `modules/billing/infrastructure/schema.ts`
-->
