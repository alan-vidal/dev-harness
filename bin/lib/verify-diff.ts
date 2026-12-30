import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { runProcess } from "./exec.ts";
import { type DatabaseEngine, extractPromptWriteLists, readAgentStateMeta } from "./frontmatter.ts";
import { detectNewDependenciesInDiff, TRUSTED_DEPENDENCY_ALLOWLIST } from "./supply-chain.ts";

export interface VerifyDiffOptions {
  agent?: string;
  prGate?: boolean;
  baseRef?: string;
  modules?: string[];
  files?: string[];
  diffText?: string;
  approvedEscalation?: string;
  reason?: string;
}

const ESCALATION_TICKET_RE = /^(?:#\d+|[A-Z]{2,10}-\d+|INC-\d+)$/;
const SENSITIVE_FOUNDATION_PATTERNS = [
  "shared/auth/**",
  "shared/database/migrations/**",
  "modules/core/**",
  "src/hooks.server.ts",
  "src/routes/api/webhooks/**",
  "**/payments/**",
  "**/checkout/**",
  "**/subscriptions/**",
  "internal/shared/auth/**",
  "internal/modules/core/**",
  "internal/shared/database/migrations/**",
  "internal/transport/middleware/**",
  "Dockerfile",
  "docker-compose.prod.yml",
  "postgresql.conf",
  "pg_hba.conf",
  "my.cnf",
  "mongod.conf",
  "scripts/db-backup*",
  ".github/workflows/db-restore-drill.yml",
  ".mcp.json",
  ".cursor/mcp.json",
  ".vscode/mcp.json",
  ".harness/mcp-allowlist.json",
] as const;

const UNSAFE_SQL_MIGRATION_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "DROP TABLE/COLUMN or TRUNCATE",
    regex: /\b(?:DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE(?:\s+TABLE)?)\b/i,
  },
  {
    label: "DROP SCHEMA/DATABASE",
    regex: /\bDROP\s+(?:SCHEMA|DATABASE)\b/i,
  },
  {
    label: "DROP POLICY or DISABLE ROW LEVEL SECURITY",
    regex: /\b(?:DROP\s+POLICY|DISABLE\s+ROW\s+LEVEL\s+SECURITY)\b/i,
  },
  {
    label: "DISABLE TRIGGER (bypasses audit/integrity trigger)",
    regex: /\bALTER\s+TABLE\s+[\w."]+\s+DISABLE\s+TRIGGER\b/i,
  },
  {
    label: "GRANT/ALTER/CREATE SUPERUSER role",
    regex: /\b(?:ALTER|CREATE)\s+(?:ROLE|USER)\b[^;]*\bSUPERUSER\b|\bGRANT\s+SUPERUSER\b/i,
  },
  { label: "RENAME COLUMN/TABLE (breaks zero-downtime)", regex: /\bRENAME\s+(?:COLUMN|TO)\b/i },
  {
    label: "ALTER COLUMN ... TYPE (locks table)",
    regex: /\bALTER\s+COLUMN\s+[\w."]+\s+(?:SET\s+DATA\s+)?TYPE\b/i,
  },
  {
    label: "ADD COLUMN ... NOT NULL without DEFAULT",
    regex: /\bADD\s+(?:COLUMN\s+)?[\w."]+\s+[^;]*\bNOT\s+NULL\b(?![^;]*\bDEFAULT\b)/i,
  },
];

const NON_CONCURRENT_INDEX_RE =
  /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)(?:IF\s+NOT\s+EXISTS\s+)?(?:[\w."'`]+\s+)?ON\s+(?:ONLY\s+)?([\w."'`]+)/gi;
const CREATE_TABLE_RE =
  /\bCREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."'`]+)/gi;

function normalizeSqlIdent(raw: string): string {
  return raw.replace(/["'`]/g, "").trim().toLowerCase();
}

function extractCreatedTables(sqlText: string): Set<string> {
  const tables = new Set<string>();
  for (const match of sqlText.matchAll(CREATE_TABLE_RE)) {
    if (match[1]) tables.add(normalizeSqlIdent(match[1]));
  }
  return tables;
}

const MYSQL_UNSAFE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "MySQL DROP DATABASE or GRANT ALL PRIVILEGES ON *.*",
    regex: /\bGRANT\s+ALL\s+PRIVILEGES\s+ON\s+\*\.\*/i,
  },
];

const MONGO_UNSAFE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "MongoDB dropDatabase()/dropCollection()",
    regex: /\.\s*(?:dropDatabase|dropCollection)\s*\(/,
  },
];

function normalizeRelPath(input: string): string {
  return input.replace(/\\/g, "/").replace(/^\.\//, "");
}

function globMatches(pattern: string, relPath: string, modules?: string[]): boolean {
  const normalizedPattern = normalizeRelPath(pattern);
  const target = normalizeRelPath(relPath);
  if (modules && modules.length > 0 && normalizedPattern.includes("{{MODULE}}")) {
    return modules.some((mod) => {
      const expanded = normalizedPattern
        .replaceAll("{{MODULE}}", mod)
        .replace(/\{\{[A-Z0-9_]+\}\}/g, "*");
      return new Bun.Glob(expanded).match(target);
    });
  }
  const cleanPattern = normalizedPattern.replace(/\{\{[A-Z0-9_]+\}\}/g, "*");
  return new Bun.Glob(cleanPattern).match(target);
}

async function runStrictGit(args: string[], cwd: string): Promise<string> {
  const res = await runProcess(["git", ...args], { cwd });
  if (res.exitCode !== 0) {
    const detail = res.stderr.trim() || `exit code ${res.exitCode}`;
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
  return res.stdout;
}

async function hasGitHead(cwd: string): Promise<boolean> {
  const workTree = await runProcess(["git", "rev-parse", "--is-inside-work-tree"], { cwd });
  if (workTree.exitCode !== 0) {
    const detail = workTree.stderr.trim() || "not a valid Git work tree";
    throw new Error(`Git repository unavailable in ${cwd}: ${detail}`);
  }
  const headCheck = await runProcess(["git", "rev-parse", "--verify", "HEAD"], { cwd });
  return headCheck.exitCode === 0;
}

function splitNonEmptyLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function readGitChangedAndUntrackedFiles(
  targetRoot: string,
  baseRef?: string,
): Promise<string[]> {
  if (baseRef) {
    const out = await runStrictGit(["diff", "--name-only", `${baseRef}...HEAD`], targetRoot);
    return [...new Set(splitNonEmptyLines(out))].sort();
  }
  const hasHead = await hasGitHead(targetRoot);
  const diffArgs = hasHead ? ["diff", "--name-only", "HEAD"] : ["diff", "--cached", "--name-only"];
  const [trackedOut, untrackedOut] = await Promise.all([
    runStrictGit(diffArgs, targetRoot),
    runStrictGit(["ls-files", "--others", "--exclude-standard"], targetRoot),
  ]);
  return [
    ...new Set([...splitNonEmptyLines(trackedOut), ...splitNonEmptyLines(untrackedOut)]),
  ].sort();
}

async function readGitCombinedDiffText(
  targetRoot: string,
  files: string[],
  baseRef?: string,
): Promise<string> {
  if (baseRef) {
    return runStrictGit(["diff", `${baseRef}...HEAD`], targetRoot);
  }
  const hasHead = await hasGitHead(targetRoot);
  const diffArgs = hasHead ? ["diff", "HEAD"] : ["diff", "--cached"];
  const parts = [await runStrictGit(diffArgs, targetRoot)];
  const untrackedOut = await runStrictGit(
    ["ls-files", "--others", "--exclude-standard"],
    targetRoot,
  );
  const untracked = new Set(splitNonEmptyLines(untrackedOut));

  for (const relPath of files) {
    if (!untracked.has(relPath) || !relPath.endsWith(".sql")) continue;
    const file = Bun.file(join(targetRoot, relPath));
    if (await file.exists()) {
      const sqlLines = (await file.text()).replace(/\r\n/g, "\n").split("\n");
      parts.push(sqlLines.map((line) => `+${line}`).join("\n"));
    }
  }
  return parts.join("\n");
}

function hasUnpairedDropTrigger(sqlText: string): boolean {
  for (const match of sqlText.matchAll(/\bDROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?([\w."]+)/gi)) {
    const rawName = (match[1] ?? "").split(".").pop() ?? "";
    if (!rawName) continue;
    const escaped = rawName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const recreated = new RegExp(`\\bCREATE\\s+TRIGGER\\s+${escaped}\\b`, "i").test(sqlText);
    if (!recreated) return true;
  }
  return false;
}

function hasUnsafeSecurityDefiner(sqlText: string): boolean {
  const fnRe = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b[\s\S]*?(?:\$\$[\s\S]*?\$\$|;)/gi;
  for (const match of sqlText.matchAll(fnRe)) {
    const block = match[0] ?? "";
    if (/\bSECURITY\s+DEFINER\b/i.test(block) && !/\bSET\s+search_path\s*=/i.test(block)) {
      return true;
    }
  }
  return false;
}

function findNonConcurrentIndexViolation(sqlText: string): string | null {
  const createdTables = extractCreatedTables(sqlText);
  for (const match of sqlText.matchAll(NON_CONCURRENT_INDEX_RE)) {
    const tableName = match[1] ? normalizeSqlIdent(match[1]) : "";
    if (tableName && createdTables.has(tableName)) continue;
    const snippet = match[0].replace(/\s+/g, " ").trim();
    return `CREATE INDEX without CONCURRENTLY on existing table ('${snippet}')`;
  }
  return null;
}

function collectRelationalPatternMatches(
  sqlText: string,
  databaseEngine: DatabaseEngine,
): string[] {
  const findings: string[] = [];
  for (const rule of UNSAFE_SQL_MIGRATION_PATTERNS) {
    if (databaseEngine !== "postgresql" && rule.label.includes("CONCURRENTLY")) continue;
    const match = sqlText.match(rule.regex);
    if (match?.[0]) {
      const snippet = match[0].replace(/\s+/g, " ").trim();
      findings.push(`${rule.label} ('${snippet}')`);
    }
  }
  if (databaseEngine === "postgresql") {
    const indexIssue = findNonConcurrentIndexViolation(sqlText);
    if (indexIssue) findings.push(indexIssue);
  }
  return findings;
}

export function detectUnsafeSqlInText(
  sqlText: string,
  databaseEngine: DatabaseEngine = "postgresql",
): string[] {
  if (databaseEngine === "none") return [];
  if (databaseEngine === "mongodb") {
    return MONGO_UNSAFE_PATTERNS.filter((r) => r.regex.test(sqlText)).map((r) => r.label);
  }
  const findings = collectRelationalPatternMatches(sqlText, databaseEngine);
  if (databaseEngine === "mysql") {
    findings.push(
      ...MYSQL_UNSAFE_PATTERNS.filter((r) => r.regex.test(sqlText)).map((r) => r.label),
    );
  }
  if (hasUnpairedDropTrigger(sqlText)) {
    findings.push("DROP TRIGGER without matching CREATE TRIGGER in same migration");
  }
  if (databaseEngine === "postgresql" && hasUnsafeSecurityDefiner(sqlText)) {
    findings.push("SECURITY DEFINER function without fixed SET search_path");
  }
  return findings;
}

function findUnlistedTrustedDepsInDiff(addedBody: string): string[] {
  const block = addedBody.match(/"trustedDependencies"\s*:\s*\[([\s\S]*?)\]/);
  if (!block?.[1]) return [];
  const unlisted: string[] = [];
  for (const m of block[1].matchAll(/"([^"]+)"/g)) {
    const pkg = m[1]?.trim();
    if (pkg && !TRUSTED_DEPENDENCY_ALLOWLIST.has(pkg)) unlisted.push(pkg);
  }
  return unlisted;
}

function collectAddedDiffViolations(
  changedFiles: string[],
  diffText: string,
  databaseEngine: DatabaseEngine,
  violations: string[],
): void {
  const addedBody = diffText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n");
  for (const finding of detectUnsafeSqlInText(addedBody, databaseEngine)) {
    violations.push(
      `Unsafe/destructive SQL detected in diff: ${finding} without --approved-escalation <TICKET-ID>`,
    );
  }
  const touchedPkg = changedFiles.some((f) => f === "package.json" || f.endsWith("/package.json"));
  const touchedGoMod = changedFiles.some((f) => f === "go.mod" || f.endsWith("/go.mod"));
  if (touchedGoMod) {
    for (const mod of detectNewDependenciesInDiff(addedBody)) {
      violations.push(
        `go.mod: new dependency '${mod}' added without --approved-escalation <TICKET-ID> (anti-slopsquatting gate)`,
      );
    }
  }
  if (!touchedPkg) return;
  if (/"(?:preinstall|install|postinstall)"\s*:/.test(addedBody)) {
    violations.push(
      "package.json: lifecycle install hook added without --approved-escalation <TICKET-ID>",
    );
  }
  for (const pkg of findUnlistedTrustedDepsInDiff(addedBody)) {
    violations.push(
      `package.json: unlisted trustedDependencies '${pkg}' added without --approved-escalation <TICKET-ID>`,
    );
  }
  if (
    /"(?:dependencies|devDependencies)"\s*:/.test(addedBody) ||
    !/trustedDependencies/.test(addedBody)
  ) {
    for (const dep of detectNewDependenciesInDiff(addedBody)) {
      violations.push(
        `package.json: new dependency '${dep}' added without --approved-escalation <TICKET-ID> (anti-slopsquatting gate)`,
      );
    }
  }
}

function collectPrGateViolations(
  changedFiles: string[],
  diffText: string,
  databaseEngine: DatabaseEngine,
  hasEscalation: boolean,
): string[] {
  if (hasEscalation) return [];
  const violations: string[] = [];
  for (const file of changedFiles) {
    if (SENSITIVE_FOUNDATION_PATTERNS.some((pat) => globMatches(pat, file))) {
      violations.push(
        `${file}: sensitive auth/infra foundation modified without --approved-escalation <TICKET-ID> ([ESCALATION_REQUIRED])`,
      );
    }
  }
  collectAddedDiffViolations(changedFiles, diffText, databaseEngine, violations);
  return violations;
}

function collectDiffViolations(params: {
  changedFiles: string[];
  diffText: string;
  writePermissions: string[];
  forbiddenWrites: string[];
  databaseEngine: DatabaseEngine;
  options: VerifyDiffOptions;
}): string[] {
  const { changedFiles, diffText, writePermissions, forbiddenWrites, databaseEngine, options } =
    params;
  const hasEscalation = Boolean(options.approvedEscalation);
  if (options.prGate) {
    return collectPrGateViolations(changedFiles, diffText, databaseEngine, hasEscalation);
  }
  const agentLabel = options.agent ?? "unknown";
  const violations: string[] = [];
  for (const file of changedFiles) {
    const isSensitive = SENSITIVE_FOUNDATION_PATTERNS.some((pat) => globMatches(pat, file));
    const isForbidden = forbiddenWrites.some((pat) => globMatches(pat, file, options.modules));
    const isAllowed = writePermissions.some((pat) => globMatches(pat, file, options.modules));
    const allowedByEscalation = hasEscalation && isSensitive && !isForbidden;
    if (isForbidden || (!isAllowed && !allowedByEscalation)) {
      violations.push(
        `${file}: outside write_permissions or inside forbidden_writes for ${agentLabel}`,
      );
    }
    if (!hasEscalation && isSensitive) {
      violations.push(
        `${file}: sensitive auth/infra foundation modified without --approved-escalation <TICKET-ID> ([ESCALATION_REQUIRED])`,
      );
    }
  }
  if (!hasEscalation) {
    collectAddedDiffViolations(changedFiles, diffText, databaseEngine, violations);
  }
  return violations;
}

async function recordEscalationAudit(
  targetRoot: string,
  options: VerifyDiffOptions,
  changedFiles: string[],
): Promise<void> {
  if (!options.approvedEscalation) return;
  const dir = join(targetRoot, ".harness/memory/escalations");
  await mkdir(dir, { recursive: true });
  const slug = options.approvedEscalation.replace(/[^A-Za-z0-9_-]/g, "");
  const record = {
    ticket: options.approvedEscalation,
    agent: options.agent ?? "PR_GATE",
    reason: options.reason ?? "explicit human escalation",
    files: changedFiles,
    recordedAt: new Date().toISOString(),
  };
  await Bun.write(join(dir, `${slug}.json`), `${JSON.stringify(record, null, 2)}\n`);
}

function validateEscalationAuth(options: VerifyDiffOptions): string | null {
  if (
    options.approvedEscalation !== undefined &&
    !ESCALATION_TICKET_RE.test(options.approvedEscalation)
  ) {
    return `verify-diff FAIL: --approved-escalation requires a valid ticket ID (e.g. INC-123, #42, SEC-9); got '${options.approvedEscalation}'`;
  }
  if (
    options.approvedEscalation !== undefined &&
    process.env.CI === "true" &&
    process.env.HARNESS_HUMAN_APPROVED_TICKET !== options.approvedEscalation
  ) {
    return `verify-diff FAIL: escalation '${options.approvedEscalation}' is not human-approved in CI (requires matching HARNESS_HUMAN_APPROVED_TICKET env var)`;
  }
  return null;
}

async function loadAgentWriteLists(
  targetRoot: string,
  options: VerifyDiffOptions,
): Promise<{ writePermissions: string[]; forbiddenWrites: string[] } | string> {
  if (options.prGate) return { writePermissions: [], forbiddenWrites: [] };
  if (!options.agent) return "verify-diff FAIL: requires --agent <ID> or --pr-gate";
  const promptName = options.agent.endsWith(".md") ? options.agent : `${options.agent}.md`;
  const promptFile = Bun.file(join(targetRoot, ".harness/prompts", promptName));
  if (!(await promptFile.exists())) {
    return `Unknown sub-agent prompt: .harness/prompts/${promptName}`;
  }
  return extractPromptWriteLists(await promptFile.text());
}

export async function runVerifyDiff(
  targetRoot: string,
  options: VerifyDiffOptions,
): Promise<number> {
  const escError = validateEscalationAuth(options);
  if (escError) {
    console.error(escError);
    return 1;
  }
  const perms = await loadAgentWriteLists(targetRoot, options);
  if (typeof perms === "string") {
    console.error(perms);
    return 1;
  }
  let changedFiles: string[];
  let diffText: string;
  try {
    changedFiles = (
      options.files ?? (await readGitChangedAndUntrackedFiles(targetRoot, options.baseRef))
    ).map(normalizeRelPath);
    diffText =
      options.diffText ??
      (await readGitCombinedDiffText(targetRoot, changedFiles, options.baseRef));
  } catch (error: unknown) {
    console.error(
      `verify-diff FAIL: unable to read git diff (${error instanceof Error ? error.message : String(error)})`,
    );
    return 1;
  }
  const { databaseEngine } = await readAgentStateMeta(targetRoot);
  const violations = collectDiffViolations({
    changedFiles,
    diffText,
    writePermissions: perms.writePermissions,
    forbiddenWrites: perms.forbiddenWrites,
    databaseEngine,
    options,
  });
  const label = options.prGate ? "pr-gate" : (options.agent ?? "unknown");
  if (violations.length > 0) {
    console.error(`verify-diff FAIL for ${label} (${violations.length} violation(s)):`);
    for (const v of violations) console.error(`  - ${v}`);
    return 1;
  }
  await recordEscalationAudit(targetRoot, options, changedFiles);
  console.log(
    options.prGate
      ? `verify-diff PASS (pr-gate, ${changedFiles.length} file(s) inspected).`
      : `verify-diff PASS for ${label} (${changedFiles.length} file(s) in scope).`,
  );
  return 0;
}
