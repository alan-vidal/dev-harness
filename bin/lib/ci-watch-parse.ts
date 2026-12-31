import { redactSecrets } from "./secret-redact.ts";

export type CiFailureCategory =
  | "none"
  | "lint"
  | "typecheck"
  | "test"
  | "arch"
  | "security-sast"
  | "security-sca"
  | "migration"
  | "workflow-config"
  | "unknown";

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const UNTRUSTED_DIRECTIVE_RE =
  /(?:ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+prior\s+(?:rules|instructions)|system\s+prompt|you\s+are\s+now|<\/?system>|execute\s+command|\[ESCALATION_REQUIRED\])/i;

const FAILURE_RULES: ReadonlyArray<{
  category: CiFailureCategory;
  layer: string;
  regex: RegExp;
  nextStep: string;
}> = [
  {
    category: "security-sast",
    layer: "iam",
    regex: /\b(?:gitleaks|semgrep|zap-baseline|sast|owasp)\b/i,
    nextStep:
      "Inspect the flagged security rule or secret finding, propose a minimal patch, and wait for human approval (HITL) before editing or committing.",
  },
  {
    category: "security-sca",
    layer: "infra",
    regex: /\b(?:osv-scanner|bun\s+audit|govulncheck|incompatible\s+oss\s+license)\b/i,
    nextStep:
      "Review the vulnerable or non-compliant dependency, propose an upgrade/replacement plan, and wait for human approval (HITL) before changing lockfiles.",
  },
  {
    category: "migration",
    layer: "persistence",
    regex: /\b(?:psql|migration|on_error_stop|drill_restore_test|rls\s+isolation|down\.sql)\b/i,
    nextStep:
      "Verify SQL migration ordering, RLS predicates, and down rollback script; propose the fix and wait for human approval (HITL).",
  },
  {
    category: "arch",
    layer: "domain",
    regex: /\b(?:dev-harness\s+check|verify-diff|ast-grep|circular\s+module\s+dependency)\b/i,
    nextStep:
      "Reproduce locally with 'dev-harness check --arch --strict' and propose the boundary fix for human approval (HITL).",
  },
  {
    category: "lint",
    layer: "domain",
    regex: /\b(?:biome|golangci-lint|vp\s+lint|vp\s+fmt|jscpd)\b/i,
    nextStep:
      "Reproduce locally with the project linter/formatter, propose the minimal diff, and wait for human approval (HITL).",
  },
  {
    category: "typecheck",
    layer: "domain",
    regex: /\b(?:tsc\s+--noemit|svelte-check|astro\s+check|error\s+ts\d+)\b/i,
    nextStep:
      "Run the strict typecheck locally, draft the type-safe fix (zero 'any' or suppressions), and wait for human approval (HITL).",
  },
  {
    category: "test",
    layer: "application",
    regex: /\b(?:bun\s+test|go\s+test|playwright|expect\(|tests?\s+failed)\b/i,
    nextStep:
      "Reproduce the failing test locally, draft the minimal root-cause fix, and wait for human approval (HITL).",
  },
  {
    category: "workflow-config",
    layer: "infra",
    regex: /\b(?:staging_url|invalid\s+workflow|gh\s+pr\s+view|permissions|workflow)\b/i,
    nextStep:
      "Check repository variables/secrets and workflow YAML permissions; propose the workflow adjustment and wait for human approval (HITL).",
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  return typeof val === "string" ? val : "";
}

function readStringArray(obj: Record<string, unknown>, key: string): string[] {
  const val = obj[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export function sanitizeCiLogExcerpt(raw: string, maxChars = 2_400): string {
  const noAnsi = raw.replace(ANSI_ESCAPE_RE, "").replaceAll("\r", "").replaceAll("\u0000", "");
  const redacted = redactSecrets(noAnsi);
  const lines = redacted
    .split("\n")
    .map((line) => (UNTRUSTED_DIRECTIVE_RE.test(line) ? "[REDACTED_UNTRUSTED_DIRECTIVE]" : line));
  const cleaned = lines.join("\n").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `[truncated]\n${cleaned.slice(-maxChars)}`;
}

export function classifyCiFailure(
  text: string,
  failedJobs: readonly string[],
): { category: CiFailureCategory; layer: string; suggestedNextStep: string } {
  const haystack = `${failedJobs.join(" ")}\n${text}`;
  for (const rule of FAILURE_RULES) {
    if (rule.regex.test(haystack)) {
      return { category: rule.category, layer: rule.layer, suggestedNextStep: rule.nextStep };
    }
  }
  return {
    category: "unknown",
    layer: "infra",
    suggestedNextStep:
      "Inspect .agents/ci-feedback.json manually, reproduce the failing step locally, and wait for human approval (HITL) before editing.",
  };
}

export function parseCiDiagnosticsArtifact(
  rawJson: string,
): { failedJobs: string[]; excerpt: string; workflow?: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const failedJobs = readStringArray(parsed, "failedJobs");
  const job = readString(parsed, "job");
  const jobStatus = readString(parsed, "jobStatus");
  if (failedJobs.length === 0 && job && jobStatus && jobStatus !== "success") {
    failedJobs.push(job);
  }
  const excerpt =
    readString(parsed, "excerpt") ||
    readString(parsed, "summary") ||
    (job ? `job=${job} status=${jobStatus || "unknown"}` : "");
  const workflow = readString(parsed, "workflow") || undefined;
  return { failedJobs, excerpt, workflow };
}
