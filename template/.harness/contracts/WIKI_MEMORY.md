---
name: domain-wiki-memory-contract
version: 1.0.0
role: On-demand L3 compounding domain knowledge base protocol (docs/wiki/ + docs/raw/)
orchestrator: ./.harness/AGENT.md
related_contracts:
  product: ./docs/PRD.md
output_artifact: ./docs/wiki/index.md
---

# On-Demand Domain Wiki Memory Contract (`.harness/contracts/WIKI_MEMORY.md`)

Adapts the compounding LLM Wiki pattern cleanly into `dev-harness` as **L3 On-Demand Domain Memory** (`0 tokens` on cold-start).

## 1. Directory Topology & Strict Boundaries

- **`./docs/wiki/index.md`** *(Git-tracked, preserved on update)*: Compact table of contents (1 row per article: topic, summary, updated date, source).
- **`./docs/wiki/log.md`** *(Git-tracked, append-only)*: Chronological log of ingestions, contradictions flagged, and lint passes.
- **`./docs/wiki/<topic>/<article>.md`** *(Git-tracked, max 1 level deep)*: Compiled domain knowledge articles.
- **`./docs/raw/public/`** *(Git-tracked, immutable)*: Sanitized public references (standards, public docs).
- **`./docs/raw/private/`** *(MUST be in `.gitignore`)*: Internal/PII raw sources (emails, exports, client PDFs). **Never commit PII or secrets.**

### Normative vs. Descriptive Boundary
- **Normative (SSOT for code & `SA_QA`):** `./docs/PRD.md` and `./docs/specs/<module>.md` always prevail.
- **Operational / Engineering Memory:** `./.harness/AGENT_STATE.md`, `CURRENT_HANDOFF.md`, `DECISIONS.md`, `lessons.jsonl`.
- **Descriptive Domain Knowledge:** `./docs/wiki/` stores *why* external rules, regulations, vendor APIs, or domain concepts work the way they do. Never duplicate functional requirements or code contracts here.

## 2. Three-Action Workflow (Strictly On-Demand)

1. **Query:** Never load `./docs/wiki/` at cold-start. When a task touches complex domain rules or external APIs, read `./docs/wiki/index.md` first and load only the 1–2 relevant articles.
2. **Ingest:** When new source material arrives in `./docs/raw/{public,private}/`, read it once, synthesize/update `./docs/wiki/<topic>/<article>.md`, update `./docs/wiki/index.md`, append to `./docs/wiki/log.md` (explicitly flagging any contradiction with prior articles), and commit separately as `docs(wiki): <summary>`.
3. **Lint:** Run `dev-harness check` (validates internal wiki links and scans for leaked secrets/credentials) and periodically prune stale articles that conflict with updated specs.
