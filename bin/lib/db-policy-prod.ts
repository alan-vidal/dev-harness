import { join } from "node:path";
import type { DatabaseEngine } from "./frontmatter.ts";
import { pathExists } from "./fs-ops.ts";
import { detectLlmSdksInRepo } from "./scaffold-cutover.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

const MAX_ATTESTATION_AGE_DAYS = 90;

const REQUIRED_PROD_CHECKS = [
  "backup321",
  "wormObjectLock",
  "pitrContinuousArchiving",
  "encryptionAtRestKms",
  "deletionProtection",
  "dedicatedBackupRole",
  "backupFailureAlerts",
  "periodicRestoreDrill",
  "deepSastTaint",
  "stagingDastZap",
  "liveRlsIdorTests",
] as const;

const TRIVIAL_EVIDENCE_RE = /^(?:ok|yes|true|done|pass|verified|n\/a|tbd|todo|-+)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function scanDockerfile(text: string, issues: string[], warnings: string[]): void {
  const fromLines = text.match(/^\s*FROM\s+[^\s]+/gim) ?? [];
  for (const line of fromLines) {
    if (/:latest(?:\s|$)/i.test(line)) {
      issues.push(`Dockerfile: base image uses mutable ':latest' tag ('${line.trim()}')`);
    }
  }
  const userMatches = [...text.matchAll(/^\s*USER\s+([^\s#]+)/gim)];
  const lastUser = userMatches.at(-1)?.[1]?.toLowerCase() ?? "";
  if (!lastUser || lastUser === "root" || lastUser === "0") {
    issues.push("Dockerfile: missing non-root USER directive (container would run as root)");
  }
  if (!/^\s*HEALTHCHECK\b/im.test(text)) {
    warnings.push("Dockerfile: missing HEALTHCHECK instruction");
  }
}

function scanDockerignore(
  text: string,
  engine: Exclude<DatabaseEngine, "none"> | "none",
  issues: string[],
  warnings: string[],
): void {
  const lines = new Set(
    text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim().replace(/\/$/, ""))
      .filter((l) => l.length > 0 && !l.startsWith("#")),
  );
  for (const req of [".git", ".env"]) {
    if (!lines.has(req)) {
      issues.push(`.dockerignore: missing mandatory exclusion '${req}'`);
    }
  }
  if (engine !== "none") {
    for (const pat of ["*.dump", "*.bak"]) {
      if (!lines.has(pat)) {
        warnings.push(`.dockerignore: recommended backup exclusion '${pat}' missing`);
      }
    }
  }
}

export async function scanContainerFiles(params: {
  targetRoot: string;
  engine: Exclude<DatabaseEngine, "none"> | "none";
  issues: string[];
  warnings: string[];
}): Promise<number> {
  let count = 0;
  const df = Bun.file(join(params.targetRoot, "Dockerfile"));
  if (await df.exists()) {
    count += 1;
    scanDockerfile(await df.text(), params.issues, params.warnings);
  }
  const di = Bun.file(join(params.targetRoot, ".dockerignore"));
  if (await di.exists()) {
    count += 1;
    scanDockerignore(await di.text(), params.engine, params.issues, params.warnings);
  }
  return count;
}

function validateProdCheckEntries(checks: Record<string, unknown>, prodIssues: string[]): void {
  for (const key of REQUIRED_PROD_CHECKS) {
    const entry = checks[key];
    if (!isRecord(entry) || typeof entry.status !== "string") {
      prodIssues.push(`prod-readiness.json: missing or invalid check entry '${key}'`);
      continue;
    }
    const evidence = String(entry.evidence ?? "").trim();
    if (entry.status !== "verified") {
      prodIssues.push(
        `prod-readiness.json: production control '${key}' must be 'verified' (currently '${entry.status}')`,
      );
    } else if (!evidence) {
      prodIssues.push(`prod-readiness.json: control '${key}' marked verified without evidence`);
    } else if (evidence.length < 8 || TRIVIAL_EVIDENCE_RE.test(evidence)) {
      prodIssues.push(
        `prod-readiness.json: control '${key}' evidence '${evidence}' is too trivial (provide concrete URI, run ID, or artifact ref)`,
      );
    }
  }
}

async function checkTerraformBudgetResource(
  targetRoot: string,
  prodIssues: string[],
): Promise<void> {
  const tfFiles = await listSortedGlob("**/*.tf", targetRoot);
  if (tfFiles.length === 0) return;
  for (const rel of tfFiles) {
    const content = await Bun.file(join(targetRoot, rel)).text();
    if (/(?:aws_budgets_budget|google_billing_budget|azurerm_consumption_budget)/i.test(content)) {
      return;
    }
  }
  prodIssues.push(
    "Terraform IaC detected without cloud cost budget resource (aws_budgets_budget / google_billing_budget / azurerm_consumption_budget)",
  );
}

async function validateProdCodeowners(targetRoot: string, prodIssues: string[]): Promise<void> {
  const codeownersFile = Bun.file(join(targetRoot, ".github/CODEOWNERS"));
  if (!(await codeownersFile.exists())) {
    prodIssues.push(".github/CODEOWNERS missing (required for production cutover)");
    return;
  }
  const text = await codeownersFile.text();
  if (text.includes("@project-maintainers")) {
    prodIssues.push(
      ".github/CODEOWNERS still contains placeholder '@project-maintainers' (assign real reviewers)",
    );
  }
  for (const req of ["/shared/auth/", "migrations/", "/package.json"]) {
    if (!text.includes(req)) {
      prodIssues.push(`.github/CODEOWNERS missing required protection for '${req}'`);
    }
  }
}

async function validateProdRepoControls(targetRoot: string, prodIssues: string[]): Promise<void> {
  await validateProdCodeowners(targetRoot, prodIssues);
  const hasVerifier = await Bun.file(join(targetRoot, "scripts/db-backup-verify.ts")).exists();
  const hasDrill = await Bun.file(
    join(targetRoot, ".github/workflows/db-restore-drill.yml"),
  ).exists();
  if (!hasVerifier || !hasDrill) {
    prodIssues.push(
      "Backup verification script or DR drill workflow missing (run 'dev-harness scaffold --backup')",
    );
  }
  await checkTerraformBudgetResource(targetRoot, prodIssues);
}

export async function detectAiUsage(targetRoot: string): Promise<string[]> {
  const sdks = await detectLlmSdksInRepo(targetRoot);
  if (sdks.length > 0) return sdks;
  if (
    (await pathExists(join(targetRoot, "modules/ai"))) ||
    (await pathExists(join(targetRoot, "internal/modules/ai")))
  ) {
    return ["modules/ai"];
  }
  return [];
}

function checkLlmBillingAttestation(
  checks: Record<string, unknown>,
  aiUsage: string[],
  prodIssues: string[],
): void {
  if (aiUsage.length === 0) return;
  const entry = checks.llmBillingHardCaps;
  if (!isRecord(entry) || typeof entry.status !== "string") {
    prodIssues.push(
      `prod-readiness.json: AI/LLM detected (${aiUsage.join(", ")}) - add and verify 'llmBillingHardCaps' control`,
    );
    return;
  }
  const evidence = String(entry.evidence ?? "").trim();
  if (entry.status !== "verified") {
    prodIssues.push(
      `prod-readiness.json: AI/LLM control 'llmBillingHardCaps' must be 'verified' (currently '${entry.status}')`,
    );
  } else if (evidence.length < 8 || TRIVIAL_EVIDENCE_RE.test(evidence)) {
    prodIssues.push(
      `prod-readiness.json: control 'llmBillingHardCaps' evidence '${evidence}' is too trivial`,
    );
  }
}

export async function validateProdAttestation(
  targetRoot: string,
  engine: Exclude<DatabaseEngine, "none">,
  todayIso: string,
  aiUsage: string[],
): Promise<string[]> {
  const rel = ".harness/memory/prod-readiness.json";
  const file = Bun.file(join(targetRoot, rel));
  if (!(await file.exists())) {
    return [
      `${rel} missing (run 'dev-harness scaffold --backup' and attest live production controls)`,
    ];
  }
  let parsed: unknown;
  try {
    parsed = await file.json();
  } catch {
    return [`${rel}: invalid JSON`];
  }
  if (!isRecord(parsed)) return [`${rel}: expected JSON object`];

  const prodIssues: string[] = [];
  if (parsed.databaseEngine !== engine) {
    prodIssues.push(
      `${rel}: databaseEngine '${String(parsed.databaseEngine)}' does not match AGENT_STATE '${engine}'`,
    );
  }
  const lastVerified = typeof parsed.lastVerifiedAt === "string" ? parsed.lastVerifiedAt : null;
  if (!lastVerified || Number.isNaN(Date.parse(lastVerified))) {
    prodIssues.push(`${rel}: lastVerifiedAt must be a valid ISO date string`);
  } else {
    const ageDays = Math.floor((Date.parse(todayIso) - Date.parse(lastVerified)) / 86_400_000);
    if (ageDays < 0) {
      prodIssues.push(
        `${rel}: lastVerifiedAt '${lastVerified}' is in the future (invalid attestation timestamp)`,
      );
    } else if (ageDays > MAX_ATTESTATION_AGE_DAYS) {
      prodIssues.push(
        `${rel}: attestation is stale (${ageDays} days old > ${MAX_ATTESTATION_AGE_DAYS} days)`,
      );
    }
  }
  if (!isRecord(parsed.checks)) {
    prodIssues.push(`${rel}: missing 'checks' object`);
  } else {
    validateProdCheckEntries(parsed.checks, prodIssues);
    checkLlmBillingAttestation(parsed.checks, aiUsage, prodIssues);
  }
  await validateProdRepoControls(targetRoot, prodIssues);
  return prodIssues;
}
