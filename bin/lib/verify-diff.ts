import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { runProcess } from "./exec.ts";
import { extractPromptWriteLists } from "./frontmatter.ts";
import { TRUSTED_DEPENDENCY_ALLOWLIST } from "./supply-chain.ts";

export interface VerifyDiffOptions {
  agent: string;
  modules?: string[];
  files?: string[];
  diffText?: string;
  approvedEscalation?: string;
  reason?: string;
}

const ESCALATION_TICKET_RE = /^(?:#\d+|[A-Z]{2,10}-\d+|INC-\d+)$/;
const SENSITIVE_FOUNDATION_PATTERNS = [
  "shared/auth/**",
  "modules/core/**",
  "src/hooks.server.ts",
  "Dockerfile",
  "docker-compose.prod.yml",
] as const;

const UNSAFE_SQL_MIGRATION_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "DROP TABLE/COLUMN or TRUNCATE",
    regex: /\b(?:DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE(?:\s+TABLE)?)\b/i,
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

export async function readGitChangedAndUntrackedFiles(targetRoot: string): Promise<string[]> {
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

async function readGitCombinedDiffText(targetRoot: string, files: string[]): Promise<string> {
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

export function detectUnsafeSqlInText(sqlText: string): string[] {
  const findings: string[] = [];
  for (const rule of UNSAFE_SQL_MIGRATION_PATTERNS) {
    const match = sqlText.match(rule.regex);
    if (match?.[0]) {
      const snippet = match[0].replace(/\s+/g, " ").trim();
      findings.push(`${rule.label} ('${snippet}')`);
    }
  }
  const createdTables = extractCreatedTables(sqlText);
  for (const match of sqlText.matchAll(NON_CONCURRENT_INDEX_RE)) {
    const tableName = match[1] ? normalizeSqlIdent(match[1]) : "";
    if (tableName && createdTables.has(tableName)) continue;
    const snippet = match[0].replace(/\s+/g, " ").trim();
    findings.push(`CREATE INDEX without CONCURRENTLY on existing table ('${snippet}')`);
    break;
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
  violations: string[],
): void {
  const addedBody = diffText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n");
  for (const finding of detectUnsafeSqlInText(addedBody)) {
    violations.push(
      `Unsafe/destructive SQL detected in diff: ${finding} without --approved-escalation <TICKET-ID>`,
    );
  }
  const touchedPkg = changedFiles.some((f) => f === "package.json" || f.endsWith("/package.json"));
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
}

function collectDiffViolations(params: {
  changedFiles: string[];
  diffText: string;
  writePermissions: string[];
  forbiddenWrites: string[];
  options: VerifyDiffOptions;
}): string[] {
  const { changedFiles, diffText, writePermissions, forbiddenWrites, options } = params;
  const hasEscalation = Boolean(options.approvedEscalation);
  const violations: string[] = [];
  for (const file of changedFiles) {
    const isForbidden = forbiddenWrites.some((pat) => globMatches(pat, file, options.modules));
    const isAllowed = writePermissions.some((pat) => globMatches(pat, file, options.modules));
    if (isForbidden || !isAllowed) {
      violations.push(
        `${file}: outside write_permissions or inside forbidden_writes for ${options.agent}`,
      );
    }
    if (!hasEscalation && SENSITIVE_FOUNDATION_PATTERNS.some((pat) => globMatches(pat, file))) {
      violations.push(
        `${file}: sensitive auth/infra foundation modified without --approved-escalation <TICKET-ID> ([ESCALATION_REQUIRED])`,
      );
    }
  }
  if (!hasEscalation) collectAddedDiffViolations(changedFiles, diffText, violations);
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
    agent: options.agent,
    reason: options.reason ?? "explicit human escalation",
    files: changedFiles,
    recordedAt: new Date().toISOString(),
  };
  await Bun.write(join(dir, `${slug}.json`), `${JSON.stringify(record, null, 2)}\n`);
}

export async function runVerifyDiff(
  targetRoot: string,
  options: VerifyDiffOptions,
): Promise<number> {
  if (
    options.approvedEscalation !== undefined &&
    !ESCALATION_TICKET_RE.test(options.approvedEscalation)
  ) {
    console.error(
      `verify-diff FAIL: --approved-escalation requires a valid ticket ID (e.g. INC-123, #42, SEC-9); got '${options.approvedEscalation}'`,
    );
    return 1;
  }
  const promptName = options.agent.endsWith(".md") ? options.agent : `${options.agent}.md`;
  const promptFile = Bun.file(join(targetRoot, ".harness/prompts", promptName));
  if (!(await promptFile.exists())) {
    console.error(`Unknown sub-agent prompt: .harness/prompts/${promptName}`);
    return 1;
  }
  const { writePermissions, forbiddenWrites } = extractPromptWriteLists(await promptFile.text());
  let changedFiles: string[];
  let diffText: string;
  try {
    changedFiles = (options.files ?? (await readGitChangedAndUntrackedFiles(targetRoot))).map(
      normalizeRelPath,
    );
    diffText = options.diffText ?? (await readGitCombinedDiffText(targetRoot, changedFiles));
  } catch (error: unknown) {
    console.error(
      `verify-diff FAIL: unable to read git diff (${error instanceof Error ? error.message : String(error)})`,
    );
    return 1;
  }
  const violations = collectDiffViolations({
    changedFiles,
    diffText,
    writePermissions,
    forbiddenWrites,
    options,
  });
  if (violations.length > 0) {
    console.error(`verify-diff FAIL for ${options.agent} (${violations.length} violation(s)):`);
    for (const v of violations) console.error(`  - ${v}`);
    return 1;
  }
  await recordEscalationAudit(targetRoot, options, changedFiles);
  console.log(`verify-diff PASS for ${options.agent} (${changedFiles.length} file(s) in scope).`);
  return 0;
}
