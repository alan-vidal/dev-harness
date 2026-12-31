import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { runProcess } from "./exec.ts";
import { type DatabaseEngine, extractPromptWriteLists, readAgentStateMeta } from "./frontmatter.ts";
import { detectNewDependenciesInDiff, diffPackageJsonObjects } from "./supply-chain.ts";
import { collectPackageJsonDiffViolations, formatDiffLocation } from "./verify-diff-pkg.ts";
import {
  type CategorizedViolation,
  checkAgentStateMonotonic,
  checkDebtBudgetMonotonic,
  detectAddedPublicRoutes,
  detectUnsafeSqlInText,
  HARNESS_CONTROL_PLANE_PATTERNS,
  isViolationAllowedByEscalation,
  parseAddedDiffLines,
  parseScopedEscalation,
  type ViolationCategory,
} from "./verify-diff-policy.ts";

export { detectUnsafeSqlInText };

export interface VerifyDiffOptions {
  agent?: string;
  prGate?: boolean;
  baseRef?: string;
  modules?: string[];
  files?: string[];
  diffText?: string;
  approvedEscalation?: string;
  escalationScopes?: string[];
  reason?: string;
}

const SENSITIVE_FOUNDATION_PATTERNS = [
  "shared/auth/**",
  "shared/database/migrations/**",
  "migrations/**",
  "modules/core/**",
  "src/hooks.server.ts",
  "frontend/src/hooks.server.ts",
  "src/routes/api/webhooks/**",
  "frontend/src/routes/api/webhooks/**",
  "**/payments/**",
  "**/checkout/**",
  "**/subscriptions/**",
  "internal/shared/auth/**",
  "internal/modules/core/**",
  "internal/shared/database/migrations/**",
  "internal/transport/middleware/**",
  "Dockerfile",
  "**/docker-compose.prod.yml",
  "**/postgresql.conf",
  "**/pg_hba.conf",
  "**/my.cnf",
  "**/mongod.conf",
  "**/*.tf",
  "scripts/db-backup*",
  ".github/workflows/db-restore-drill.yml",
  ".mcp.json",
  "mcp.json",
  ".cursor/mcp.json",
  ".vscode/mcp.json",
  ".gemini/settings.json",
  "claude_desktop_config.json",
  ".harness/mcp-allowlist.json",
] as const;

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
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`);
  }
  return res.stdout;
}

async function hasGitHead(cwd: string): Promise<boolean> {
  const wt = await runProcess(["git", "rev-parse", "--is-inside-work-tree"], { cwd });
  if (wt.exitCode !== 0) {
    throw new Error(`Git repository unavailable in ${cwd}: ${wt.stderr.trim() || "invalid repo"}`);
  }
  return (await runProcess(["git", "rev-parse", "--verify", "HEAD"], { cwd })).exitCode === 0;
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

const UNTRACKED_CONTENT_RE =
  /(?:\.sql$|(^|\/)(?:package\.json|go\.mod|\+server\.ts|\+page\.server\.ts)$|^internal\/transport\/http\/.+\.go$|migrations\/.+\.[tj]s$)/;

async function readGitCombinedDiffText(
  targetRoot: string,
  files: string[],
  baseRef?: string,
): Promise<string> {
  if (baseRef) return runStrictGit(["diff", `${baseRef}...HEAD`], targetRoot);
  const hasHead = await hasGitHead(targetRoot);
  const parts = [await runStrictGit(hasHead ? ["diff", "HEAD"] : ["diff", "--cached"], targetRoot)];
  const untracked = new Set(
    splitNonEmptyLines(
      await runStrictGit(["ls-files", "--others", "--exclude-standard"], targetRoot),
    ),
  );
  for (const relPath of files) {
    if (!untracked.has(relPath) || !UNTRACKED_CONTENT_RE.test(relPath)) continue;
    const file = Bun.file(join(targetRoot, relPath));
    if (await file.exists()) {
      const textLines = (await file.text()).replace(/\r\n/g, "\n").split("\n");
      parts.push(
        `diff --git a/${relPath} b/${relPath}\n+++ b/${relPath}\n@@ -0,0 +1,${textLines.length} @@\n${textLines.map((l) => `+${l}`).join("\n")}`,
      );
    }
  }
  return parts.join("\n");
}

async function collectSemanticPackageJsonViolations(
  targetRoot: string,
  changedFiles: string[],
  baseRef: string | undefined,
  violations: CategorizedViolation[],
): Promise<void> {
  const ref = baseRef ?? "HEAD";
  for (const rel of changedFiles) {
    if (rel !== "package.json" && !rel.endsWith("/package.json")) continue;
    const currFile = Bun.file(join(targetRoot, rel));
    if (!(await currFile.exists())) continue;
    const baseRes = await runProcess(["git", "show", `${ref}:${rel}`], { cwd: targetRoot });
    const baseRaw = baseRes.exitCode === 0 ? baseRes.stdout : null;
    violations.push(...diffPackageJsonObjects(baseRaw, await currFile.text(), rel));
  }
}

function collectAddedDiffViolations(
  changedFiles: string[],
  diffText: string,
  databaseEngine: DatabaseEngine,
  useSemanticPkgDiff: boolean,
  violations: CategorizedViolation[],
): void {
  const addedLines = parseAddedDiffLines(diffText);
  const addedBody =
    addedLines.length > 0
      ? addedLines.map((l) => l.text).join("\n")
      : diffText
          .replace(/\r\n/g, "\n")
          .split("\n")
          .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
          .map((l) => l.slice(1))
          .join("\n");
  for (const finding of detectUnsafeSqlInText(addedBody, databaseEngine)) {
    const snippet = finding.match(/'([^']+)'/)?.[1];
    violations.push({
      category: "sql",
      message: `${formatDiffLocation(addedLines, snippet)}Unsafe/destructive SQL detected: ${finding} without --approved-escalation sql:<TICKET-ID>`,
    });
  }
  violations.push(...detectAddedPublicRoutes(addedLines));
  const touchedGoMod = changedFiles.some((f) => f === "go.mod" || f.endsWith("/go.mod"));
  if (touchedGoMod) {
    for (const mod of detectNewDependenciesInDiff(addedBody)) {
      violations.push({
        category: "deps",
        message: `${formatDiffLocation(addedLines, mod)}go.mod: new dependency '${mod}' added without --approved-escalation deps:<TICKET-ID>`,
      });
    }
  }
  if (
    !useSemanticPkgDiff &&
    changedFiles.some((f) => f === "package.json" || f.endsWith("/package.json"))
  ) {
    collectPackageJsonDiffViolations(addedLines, addedBody, violations);
  }
}

async function collectControlPlaneViolations(
  targetRoot: string,
  changedFiles: string[],
  baseRef: string | undefined,
  violations: CategorizedViolation[],
): Promise<void> {
  for (const file of changedFiles) {
    if (file === ".harness/debt-budget.json") {
      const check = await checkDebtBudgetMonotonic(targetRoot, baseRef);
      if (check.violation) violations.push(check.violation);
      continue;
    }
    if (file === ".harness/AGENT_STATE.md") {
      const stateViolation = await checkAgentStateMonotonic(targetRoot, baseRef);
      if (stateViolation) violations.push(stateViolation);
      continue;
    }
    if (HARNESS_CONTROL_PLANE_PATTERNS.some((pat) => globMatches(pat, file))) {
      violations.push({
        category: "harness",
        message: `${file}: harness control-plane file modified without --approved-escalation harness:<TICKET-ID> ([ESCALATION_REQUIRED])`,
      });
    }
  }
}

function collectAgentScopeMessages(params: {
  changedFiles: string[];
  writePermissions: string[];
  forbiddenWrites: string[];
  options: VerifyDiffOptions;
  hasEscalation: boolean;
  escalationScopes: Set<ViolationCategory | "all"> | null;
}): string[] {
  const { changedFiles, writePermissions, forbiddenWrites, options } = params;
  const agentLabel = options.agent ?? "unknown";
  const sensitiveAllowed = isViolationAllowedByEscalation(
    "sensitive",
    params.hasEscalation,
    params.escalationScopes,
  );
  const messages: string[] = [];
  for (const file of changedFiles) {
    const isSensitive = SENSITIVE_FOUNDATION_PATTERNS.some((pat) => globMatches(pat, file));
    const isForbidden = forbiddenWrites.some((pat) => globMatches(pat, file, options.modules));
    const isAllowed = writePermissions.some((pat) => globMatches(pat, file, options.modules));
    if (isForbidden || (!isAllowed && !(isSensitive && sensitiveAllowed))) {
      messages.push(
        `${file}: outside write_permissions or inside forbidden_writes for ${agentLabel}`,
      );
    }
    if (isSensitive && !sensitiveAllowed) {
      messages.push(
        `${file}: sensitive auth/infra foundation modified without --approved-escalation <TICKET-ID>`,
      );
    }
  }
  return messages;
}

async function collectDiffViolations(params: {
  targetRoot: string;
  changedFiles: string[];
  diffText: string;
  writePermissions: string[];
  forbiddenWrites: string[];
  databaseEngine: DatabaseEngine;
  options: VerifyDiffOptions;
  hasEscalation: boolean;
  escalationScopes: Set<ViolationCategory | "all"> | null;
}): Promise<string[]> {
  const { changedFiles, diffText, databaseEngine, options } = params;
  const rawViolations: CategorizedViolation[] = [];
  let scopeMessages: string[] = [];
  await collectControlPlaneViolations(
    params.targetRoot,
    changedFiles,
    options.baseRef,
    rawViolations,
  );
  if (options.prGate) {
    for (const file of changedFiles) {
      if (SENSITIVE_FOUNDATION_PATTERNS.some((pat) => globMatches(pat, file))) {
        rawViolations.push({
          category: "sensitive",
          message: `${file}: sensitive auth/infra foundation modified without --approved-escalation <TICKET-ID>`,
        });
      }
    }
  } else {
    scopeMessages = collectAgentScopeMessages(params);
  }
  const useSemanticPkgDiff = options.diffText === undefined;
  if (useSemanticPkgDiff) {
    await collectSemanticPackageJsonViolations(
      params.targetRoot,
      changedFiles,
      options.baseRef,
      rawViolations,
    );
  }
  collectAddedDiffViolations(
    changedFiles,
    diffText,
    databaseEngine,
    useSemanticPkgDiff,
    rawViolations,
  );
  const filtered = rawViolations
    .filter(
      (v) =>
        !isViolationAllowedByEscalation(v.category, params.hasEscalation, params.escalationScopes),
    )
    .map((v) => v.message);
  return [...scopeMessages, ...filtered];
}

async function recordEscalationAudit(
  targetRoot: string,
  options: VerifyDiffOptions,
  ticket: string | undefined,
  scopes: Set<ViolationCategory | "all"> | null,
  changedFiles: string[],
): Promise<void> {
  if (!ticket) return;
  const dir = join(targetRoot, ".harness/memory/escalations");
  await mkdir(dir, { recursive: true });
  const slug = ticket.replace(/[^A-Za-z0-9_-]/g, "");
  const isCiVerified = process.env.CI === "true";
  const record = {
    ticket,
    scopes: scopes ? [...scopes] : ["sensitive", "deps", "sql"],
    approvalStatus: isCiVerified ? "ci_human_verified" : "local_unverified_pending_ci",
    agent: options.agent ?? "PR_GATE",
    reason: options.reason ?? "explicit human escalation",
    files: changedFiles,
    recordedAt: new Date().toISOString(),
  };
  await Bun.write(join(dir, `${slug}.json`), `${JSON.stringify(record, null, 2)}\n`);
  if (!isCiVerified) {
    console.warn(
      `  [WARN] Local escalation '${ticket}' recorded as 'local_unverified_pending_ci'. CI --pr-gate requires maintainer APPROVED review + PR label.`,
    );
  }
}

async function loadAgentWriteLists(
  targetRoot: string,
  options: VerifyDiffOptions,
): Promise<{ writePermissions: string[]; forbiddenWrites: string[] } | string> {
  if (options.prGate) return { writePermissions: [], forbiddenWrites: [] };
  if (!options.agent) return "verify-diff FAIL: requires --agent <ID> or --pr-gate";
  const promptName = options.agent.endsWith(".md") ? options.agent : `${options.agent}.md`;
  const promptFile = Bun.file(join(targetRoot, ".harness/prompts", promptName));
  if (!(await promptFile.exists()))
    return `Unknown sub-agent prompt: .harness/prompts/${promptName}`;
  return extractPromptWriteLists(await promptFile.text());
}

function isCiEscalationAuthorized(
  ticket: string | undefined,
  rawEscalation: string | undefined,
): boolean {
  if (ticket === undefined || process.env.CI !== "true") return true;
  const approved = process.env.HARNESS_HUMAN_APPROVED_TICKET;
  return approved === ticket || approved === rawEscalation;
}

function validateVerifyDiffEscalation(
  options: VerifyDiffOptions,
):
  | { error: string }
  | { ticket: string | undefined; scopes: Set<ViolationCategory | "all"> | null } {
  const parsedEsc = parseScopedEscalation(options.approvedEscalation, options.escalationScopes);
  if (parsedEsc.error) return { error: parsedEsc.error };
  if (!isCiEscalationAuthorized(parsedEsc.ticket, options.approvedEscalation)) {
    return {
      error: `verify-diff FAIL: escalation '${options.approvedEscalation}' is not human-approved in CI (requires matching HARNESS_HUMAN_APPROVED_TICKET env var)`,
    };
  }
  return { ticket: parsedEsc.ticket, scopes: parsedEsc.scopes };
}

export async function runVerifyDiff(
  targetRoot: string,
  options: VerifyDiffOptions,
): Promise<number> {
  const esc = validateVerifyDiffEscalation(options);
  if ("error" in esc) {
    console.error(esc.error);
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
  const violations = await collectDiffViolations({
    targetRoot,
    changedFiles,
    diffText,
    writePermissions: perms.writePermissions,
    forbiddenWrites: perms.forbiddenWrites,
    databaseEngine,
    options,
    hasEscalation: Boolean(esc.ticket),
    escalationScopes: esc.scopes,
  });
  const label = options.prGate ? "pr-gate" : (options.agent ?? "unknown");
  if (violations.length > 0) {
    console.error(`verify-diff FAIL for ${label} (${violations.length} violation(s)):`);
    for (const v of violations) console.error(`  - ${v}`);
    return 1;
  }
  await recordEscalationAudit(targetRoot, options, esc.ticket, esc.scopes, changedFiles);
  console.log(
    options.prGate
      ? `verify-diff PASS (pr-gate, ${changedFiles.length} file(s) inspected).`
      : `verify-diff PASS for ${label} (${changedFiles.length} file(s) in scope).`,
  );
  return 0;
}
