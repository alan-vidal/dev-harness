import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readAgentStateMeta } from "./frontmatter.ts";
import type { SelectedStackLevel } from "./wizard.ts";

export const KICKOFF_REL_PATH = ".harness/kickoff/KICKOFF.md";

export interface KickoffOptions {
  level?: SelectedStackLevel;
  write?: boolean;
  force?: boolean;
}

interface LevelKickoffSpec {
  title: string;
  stackSummary: string;
  infoFlowPrompts: string;
  mermaidHint: string;
  gate2Questions: string;
  scaffoldCmd: string;
  planChecklist: string;
}

const LEVEL_SPECS: Readonly<Record<SelectedStackLevel, LevelKickoffSpec>> = {
  L1: {
    title: "Level 1 — Static / Landing (Astro + Tailwind v4 + Bun)",
    stackSummary:
      "Minimal Astro (`--template minimal`), Tailwind CSS v4 (`@tailwindcss/vite`, `@theme`), Zod 4, native Astro `i18n`, Biome XOR `vite-plus`.",
    infoFlowPrompts: `- **Content sources & pages:** [e.g., static copy, Markdown/Content Collections, CMS/API feeds, key landing routes]
- **User inputs & lead/form flows:** [e.g., contact/waitlist form -> Zod 4 validation -> email/webhook/CRM destination]
- **External integrations (if any):** [e.g., analytics, newsletter provider, booking link — capabilities only, no stack override]
- **Languages (\`i18n\`):** [e.g., single language or bilingual \`es\`/\`en\`]`,
    mermaidHint:
      "Use `flowchart LR` showing Content Sources / Visitors -> Astro Pages & Endpoints -> External Destinations (Forms/Email/CMS). Mark MVP nodes with solid borders and future Phase 2/Backlog pages or flows with dashed borders (`classDef future stroke-dasharray: 5 5`).",
    gate2Questions: `- Confirm \`toolchain_profile\` (\`bun-biome\` default XOR \`vite-plus\`).
- Confirm **hosting provider** (Hosting Guardrail: Cloudflare Pages / Vercel / Netlify / VPS).
- Confirm \`i18n_enabled\` and locales.
- Confirm whether the future feature horizon still fits **L1** (if auth/RBAC or relational DB migrations are planned soon, propose upgrading to **L2** via \`dev-harness update --level full\`).`,
    scaffoldCmd: "`dev-harness scaffold --visual-audit` (generates `scripts/visual-audit.ts`)",
    planChecklist: `- Phase 1: Freeze \`docs/PRD.md\` (with approved Mermaid flow diagram) & \`DESIGN.md\`.
- Phase 2: Confirm hosting, \`toolchain_profile\`, \`i18n\`, and run \`dev-harness scaffold --visual-audit\`.
- Phase 3: Lock aesthetic direction (\`SA1_DESIGN\` 3x -> \`docs/DESIGN_BRIEF.md\`).
- Phase 4: Build pages, layouts, components, and forms (verify with \`bunx astro check\`, active linter, \`dev-harness check --arch --strict\`).
- Phase 5: Run Closed Visual Loop (\`SA2_DESIGN\` via \`bun scripts/visual-audit.ts\` -> \`SA3_DESIGN\` -> re-verify) and \`SA_QA\` E2E.`,
  },
  L2: {
    title: "Level 2 — SaaS / Web App (SvelteKit 3 + Svelte 5 + Bun + PostgreSQL + Drizzle)",
    stackSummary:
      "11-layer Modular Monolith (or 4-file Compact Mode for <= 250 LOC CRUDs), SvelteKit 3 (`vite.config.ts`), Svelte 5 Runes & `{@attach}`, Bun, PostgreSQL + Drizzle ORM (`drizzle-orm/postgres-js` or `Bun.sql`), Zod 4, `@opentelemetry/api`, Paraglide JS.",
    infoFlowPrompts: `- **Actors, roles & permissions (RBAC):** [e.g., Admin, Manager, Employee — who can read/create/approve/delete what]
- **Core entities & lifecycles:** [e.g., Person, TimeOffRequest (draft -> pending -> approved/rejected), CostCenter]
- **Information flows (Input -> Validation -> State Change -> Side Effects):** [Describe step by step how data enters, who owns it, what triggers notifications/audits/exports]
- **Ownership, multitenancy & PII/audit rules:** [Single-tenant or multi-tenant RLS? Sensitive PII fields? Retention/audit requirements?]
- **External webhooks / integrations:** [e.g., email notifications, billing, ERP export — capability and fallback]`,
    mermaidHint:
      "Use `flowchart TD` or `flowchart LR` showing Actors -> Delivery Routes -> Module Facades (`modules/<domain>`) -> Exclusive PostgreSQL Schemas (`schema_<domain>`) + Async Events/Outbox + `schema_core.audit_logs`. Mark MVP modules with solid borders and planned Phase 2/Backlog modules (e.g., People, Expenses, Payroll) with dashed borders (`classDef future stroke-dasharray: 5 5`) to lock clean scalar-ID and event boundaries without building speculative code.",
    gate2Questions: `- Confirm \`toolchain_profile\` (\`bun-biome\` default XOR \`vite-plus\`).
- Confirm **hosting provider** (Hosting Guardrail: Coolify / Dokku / Docker Compose / Railway / Fly.io / Cloud).
- Confirm \`multitenancy\` (true/false for PostgreSQL RLS & \`tenant_id\` checks), \`i18n_enabled\` + locales, and opt-in \`CachePort\` (Valkey OSS) or Layer 10 AI if needed.
- Confirm DB driver (Priority 1 \`Bun.sql\` vs Priority 2 \`drizzle-orm/postgres-js\` for PG session timeouts & \`drizzle-kit\` parity) and record any justified exception in \`docs/STACK_ADJUSTMENT.md\`.`,
    scaffoldCmd:
      "`dev-harness scaffold --gate2b` (generates Zod 4 `env.ts`, ALS `logger`, `@opentelemetry/api` `telemetry.ts`, `app-error`/`pg-error`/`wrappers`, `security-headers.ts`, `hooks.server.ts`, `/healthz`, `0000_audit_logs_partitioned.sql`, `resilience.ts`, `shutdown.ts`, `scripts/visual-audit.ts`, `smoke.k6.js`)",
    planChecklist: `- Gate 1: Freeze \`docs/PRD.md\` (with approved Mermaid flow diagram & Module Map) and \`docs/specs/<mvp-module>.md\` (\`PRD_MODULO.md\`).
- Gate 2 & 2B: Confirm hosting/\`toolchain_profile\`/\`i18n\`/\`multitenancy\`, run \`dev-harness scaffold --gate2b\`, install latest stable deps (\`bun add\`, including \`@opentelemetry/api\`), verify \`dev-harness doctor --strict && dev-harness check --arch --strict\`.
- Gate 3: Resolve \`DESIGN.md\` gaps -> \`SA1_DESIGN\` 3x -> lock \`docs/DESIGN_BRIEF.md\`.
- Phase 4 (MVP Module Waves in DAG order): \`modules/core\` first -> domain modules (Compact Mode vs full 6-folder anatomy) via \`SA_BUILDER\` + \`docs/specs/<m>.tasks.md\` + unit/integration tests.
- Phase 5: Closed Visual Loop (\`SA2_DESIGN\` + \`SA3_DESIGN\`), parallel \`SA_QA\` + \`SA_AUDITOR\`, atomic commits, and Pre-Prod Hardening Gate (\`dev-harness scaffold --cutover\`).
- Future Roadmap Waves (Phase 2 / 6-12m): Documented as deferred waves in \`docs/IMPLEMENTATION_PLAN.md\` (zero speculative Day-0 code).`,
  },
  L3: {
    title: "Level 3 — High Concurrency / AI (Go Backend + SvelteKit/Astro Frontend)",
    stackSummary:
      "Go Modular Monolith (`cmd/api/`, `internal/modules/<d>/`, `sqlc` + `pgx`, `golangci-lint` v2, Valkey OSS, `internal/workers/`, Layer 10 `internal/modules/ai/`) + Bun/TS Frontend (`frontend/src/**`).",
    infoFlowPrompts: `- **Actors, RBAC & multi-tenancy:** [Roles, tenant isolation, rate-limit tiers]
- **Frontend <-> Go API boundaries:** [Sync REST/ConnectRPC queries & commands vs async job submission]
- **Core entities, PostgreSQL schemas & Valkey caching flows:** [Which entities live in PG, which hot reads need Valkey TTL/invalidation]
- **Background workers & high-concurrency pipelines:** [Long-running jobs, queues, idempotency keys, retries]
- **AI / LLM flows (Layer 10, if applicable):** [Prompts, structured output contracts, latency/cost budgets, deterministic fallback, SHA-256 caching]`,
    mermaidHint:
      "Use `flowchart LR` showing Frontend (`frontend/src`) -> Go Transport/Middleware -> Go Module Facades (`internal/modules/<d>`) -> PostgreSQL (`sqlc`/`pgx`) + Valkey Cache + Async Workers (`internal/workers/`) + AI Layer 10 (`internal/modules/ai/`). Mark MVP modules solid and planned Phase 2/Backlog modules dashed (`classDef future stroke-dasharray: 5 5`) to lock clean module/event seams without speculative code.",
    gate2Questions: `- Confirm **frontend framework** (SvelteKit 3 vs Astro) under \`frontend/\` and \`toolchain_profile\` (\`bun-biome\` XOR \`vite-plus\`).
- Confirm **hosting provider** (Hosting Guardrail: Docker Compose / Coolify / Fly.io / Cloud / K8s) and Go deployment (\`distroless\`).
- Confirm \`multitenancy\`, \`i18n_enabled\` + locales, Valkey OSS caching scope, and AI provider/fallback guardrails.`,
    scaffoldCmd:
      "`dev-harness scaffold --gate2b --level go` + `dev-harness scaffold --visual-audit`",
    planChecklist: `- Gate 1: Freeze \`docs/PRD.md\` (with approved Mermaid flow diagram & Module Map) and \`docs/specs/<mvp-module>.md\`.
- Gate 2 & 2B: Confirm frontend framework, hosting, \`toolchain_profile\`, \`multitenancy\`; run \`dev-harness scaffold --gate2b --level go\` + \`--visual-audit\`; verify \`dev-harness doctor --strict && dev-harness check --arch --strict\`.
- Gate 3: Resolve \`DESIGN.md\` gaps -> \`SA1_DESIGN\` 3x -> lock \`docs/DESIGN_BRIEF.md\`.
- Phase 4 (MVP Waves in DAG order): Go \`internal/modules/core\` -> domain/AI modules & workers (\`go test -race ./...\`, \`golangci-lint\`) -> \`frontend/\` delivery views.
- Phase 5: Closed Visual Loop (\`SA2_DESIGN\`/\`SA3_DESIGN\`), parallel \`SA_QA\` + \`SA_AUDITOR\`, atomic commits, and Pre-Prod Hardening Gate (\`dev-harness scaffold --cutover\`).
- Future Roadmap Waves (Phase 2 / 6-12m): Documented as deferred waves in \`docs/IMPLEMENTATION_PLAN.md\` (zero speculative Day-0 code).`,
  },
};

export function renderKickoffPrompt(level: SelectedStackLevel): string {
  const spec = LEVEL_SPECS[level];
  return `# Project Kickoff Prompt — ${spec.title}

> **Preserved editable brief (NOT SHA-256 locked):** Fill in Section 1 below with as much business, information-flow, roadmap, and design context as you have (leave unknowns blank), then tell your AI agent: **"Execute \`.harness/kickoff/KICKOFF.md\`"**.
> Regenerate a clean copy anytime via \`dev-harness kickoff --level ${level.toLowerCase()} --write --force\`.

---

## 1. User Project Brief (Fill In — Leave Unknowns Blank)

### 1.1. Business Decisions, Rules & Problem
- **Project name & core problem:** [Fill in — what problem does this solve, for whom, and why does it matter?]
- **Non-negotiable business rules & invariants:** [Fill in — approvals, calculations, state transitions, legal/compliance rules]
- **MVP scope (Phase 1) vs. Explicit Out of Scope:** [Fill in]

### 1.2. Product Horizon & Future Features (6–12 Months Roadmap)
*(Knowing upcoming modules — e.g., starting with Time-Off Requests now, adding People, Expenses, or Payroll later — lets the agent design clean DB/module seams on Day 0 without writing speculative code.)*
- **Phase 2 / Upcoming modules & features:** [Fill in — list future modules or write "MVP only"]
- **Shared entities across MVP & future modules:** [Fill in — e.g., Users/People, Cost Centers, Approvals, Audit Trail]

### 1.3. Information & Data Flows *(Domain Definition Only — Does NOT Alter \`STACK.md\`)*
${spec.infoFlowPrompts}

### 1.4. Initial Design & UX Considerations
- **Brand tone & material/editorial reference:** [Fill in — avoid vague words like "modern" or "clean"; or write "Delegate to SA1"]
- **Color scheme & density:** [Light / Dark / Dual | Sober transactional / Editorial / Analytical]
- **Critical user journeys & views:** [Fill in — top 3–5 screens or workflows]

---

## 2. Agent Execution Protocol (Read-Only Instructions for the AI Agent)

**Language rule:** Conduct the entire interview, diagrams, and human-facing documentation (\`docs/PRD.md\`, \`docs/IMPLEMENTATION_PLAN.md\`) in the **user's language** (keep code identifiers, technical comments, and config keys in English per \`STACK.md\`).

**SSOT boundary:** Never duplicate or override \`.harness/contracts/STACK.md\` or \`.harness/contracts/ARCHITECTURE.md\`. Business rules and information flows in Section 1 define **domain semantics only**; any technical stack exception requires \`docs/STACK_ADJUSTMENT.md\` with a \`sunset_date\`.

**Target stack baseline (${level}):** ${spec.stackSummary} (consult \`.harness/ecosystem.json\` for decoupled modern tool idioms).

### Stage 0 — Internal Harness Inspection & Brownfield Detection (Run First)
1. Read \`.harness/AGENT_STATE.md\`, \`.harness/ecosystem.json\`, \`docs/PRD.md\`, and \`DESIGN.md\`.
2. Run \`dev-harness doctor\` and \`dev-harness map\` to inspect the live environment and existing modules/routes.
3. **Brownfield branch:** If existing application source code is detected under \`src/\`, \`modules/\`, \`internal/\`, or \`frontend/\`, include legacy baseline capture (\`dev-harness check --arch --snapshot-debt\`) and existing module discovery (\`.agents/repo_map.md\`) in the plan.
4. **Zero redundant questions:** Never ask about fields already answered in Section 1, \`docs/PRD.md\`, \`DESIGN.md\`, or \`AGENT_STATE.md\`. If the user's scope requires a different stack level than \`${level}\`, recommend switching via \`dev-harness kickoff --level <l1|l2|l3> --write --force\` before continuing.

### Stage 1 — Focused Gate-by-Gate Interview (Provide a Recommended Option for Every Question)
Ask only what is missing or ambiguous, in **3 short rounds** (wait for user answers between rounds):

- **Round 1 — Business Rules, Information Flows & Future Feature Horizon (Stack-Neutral):**
  1. Clarify missing business invariants, actors/RBAC, entity ownership, data inputs/outputs, and upcoming Phase 2 / 6–12m modules.
  2. **Mandatory Approval Gate — Mermaid Information Flow Diagram:** Generate a Mermaid diagram synthesizing all agreed information flows (${spec.mermaidHint}).
  3. **HALT and ask the user to explicitly approve, modify, or change the Mermaid diagram** before moving to Round 2.

- **Round 2 — Operational Stack & Gate 2 Configuration:**
${spec.gate2Questions}

- **Round 3 — Aesthetic & Accessibility Gate 3 (\`DESIGN.md\`):**
  - Resolve remaining \`[Fill in]\` fields in \`DESIGN.md\` (Section 0), or confirm **Option B** delegation to 3 parallel \`SA1_DESIGN\` proposals.

### Stage 2 — Persist SSOT Contracts & Generate Step-by-Step Action Plan (No App Code Yet!)
Once all 3 rounds and the Mermaid Information Flow Diagram are approved:
1. Update **\`docs/PRD.md\`** (embedding the approved Mermaid Information Flow Diagram, full RBAC matrix, ubiquitous language, and MVP + Phase 2/Backlog **Module Map**).
2. Update **\`DESIGN.md\`** (filling answered invariants or marking \`[Delegated to SA1 in Phase 3]\`) and **\`.harness/AGENT_STATE.md\`** (\`stack_level: "${level}"\`, \`toolchain_profile\`, \`hosting_provider\`, \`i18n_enabled\`, \`multitenancy\`).
3. Create versioned **\`docs/IMPLEMENTATION_PLAN.md\`** containing an optimized, ordered, step-by-step execution roadmap:
   - Exact \`dev-harness\` commands (including ${spec.scaffoldCmd}).
   - DAG-ordered MVP module sequence, migrations, and verification checkpoints:
${spec.planChecklist}
   - Separate **Future Roadmap Waves (Phase 2 / Backlog)** showing exact extension seams (scalar IDs, events, permissions) with **zero speculative code in MVP**.
4. **HARD STOP:** Present a concise summary of updated SSOT files and \`docs/IMPLEMENTATION_PLAN.md\`, and **wait for explicit user approval before writing any application code**.
`;
}

export async function writeKickoffPrompt(
  targetRoot: string,
  level: SelectedStackLevel,
  options: { force?: boolean } = {},
): Promise<"created" | "updated" | "skipped"> {
  const dest = join(targetRoot, KICKOFF_REL_PATH);
  const exists = await Bun.file(dest).exists();
  if (exists && !options.force) return "skipped";
  await mkdir(dirname(dest), { recursive: true });
  await Bun.write(dest, renderKickoffPrompt(level));
  return exists ? "updated" : "created";
}

export async function runKickoff(
  targetRoot: string,
  options: KickoffOptions = {},
): Promise<number> {
  const meta = await readAgentStateMeta(targetRoot);
  const resolvedLevel: SelectedStackLevel =
    options.level ?? (meta.stackLevel === "uninitialized" ? "L2" : meta.stackLevel);

  if (options.write || options.force) {
    const status = await writeKickoffPrompt(targetRoot, resolvedLevel, {
      force: Boolean(options.force),
    });
    if (status === "skipped") {
      console.log(
        `  [=] ${KICKOFF_REL_PATH} already exists (pass --force to overwrite with fresh ${resolvedLevel} template)`,
      );
    } else {
      console.log(
        `  [${status === "created" ? "+" : "~"}] ${KICKOFF_REL_PATH} (${resolvedLevel} kickoff prompt ${status})`,
      );
    }
    return 0;
  }

  process.stdout.write(renderKickoffPrompt(resolvedLevel));
  return 0;
}
