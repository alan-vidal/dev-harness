import { isAbsolute, join, relative } from "node:path";
import { runProcess } from "./exec.ts";
import { PACKAGE_ROOT, resolveLocalBin } from "./manifest.ts";
import { redactSecrets } from "./secret-redact.ts";

export interface AstGrepResult {
  status: "pass" | "fail" | "skipped";
  issues: string[];
  securityIssues?: string[];
  issueCount?: number;
  debtIssueCount?: number;
  reason?: string;
  missingBinary?: boolean;
}

interface AstGrepJsonMatch {
  ruleId?: string;
  severity?: string;
  file?: string;
  message?: string;
  note?: string;
  lines?: string;
  range?: { start?: { line?: number; column?: number } };
}

const SECURITY_AST_RULE_IDS: ReadonlySet<string> = new Set([
  "no-sql-string-interp",
  "go-no-sql-concat",
  "go-no-sql-string-plus",
  "no-command-injection",
  "go-no-shell-exec",
  "no-dynamic-code-exec",
  "no-unsafe-html",
  "no-unsafe-astro-html",
  "no-unsafe-dom-html",
  "no-global-process-escape",
  "no-raw-process-env",
  "no-import-meta-env-secret",
  "no-bracket-process-env",
  "no-public-env-secret-name",
  "go-no-raw-env",
  "no-hardcoded-role-check",
  "no-client-token-storage",
  "no-insecure-cookie-flags",
  "no-response-stack-leak",
  "no-raw-stdout-write",
  "no-svelte-server-barrel",
  "no-svelte-server-barrel-markup",
  "no-unjustified-suppression",
  "no-ts-ignore-everywhere",
  "go-no-unjustified-nolint",
  "no-unsafe-double-cast",
  "no-explicit-any-cast",
  "no-unstrict-zod-input",
  "no-io-in-domain",
  "no-server-global-mutable-cache",
  "no-skipped-tests",
  "no-playwright-wait-for-timeout",
  "no-tautological-assertion",
]);

function formatJsonMatch(targetRoot: string, match: AstGrepJsonMatch): string {
  const sev = match.severity === "warning" ? "warning" : "error";
  const ruleId = match.ruleId?.trim() || "unknown-rule";
  const rawFile = match.file ?? "";
  const relFile = rawFile
    ? (isAbsolute(rawFile) ? relative(targetRoot, rawFile) : rawFile).replace(/\\/g, "/")
    : "unknown-file";
  const line = (match.range?.start?.line ?? 0) + 1;
  const col = (match.range?.start?.column ?? 0) + 1;
  const message = (match.message ?? "").replace(/\s+/g, " ").trim();
  const snippet = redactSecrets((match.lines ?? "").replace(/\s+/g, " ").trim()).slice(0, 90);
  const note = (match.note ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^Ref:\s*/i, "");
  const parts = [`${sev}[${ruleId}] ${relFile}:${line}:${col} -- ${message}`];
  if (snippet) parts.push(`| Found: ${snippet}`);
  if (note) parts.push(`| Ref: ${note}`);
  return parts.join(" ");
}

function parseAstGrepJsonFindings(
  targetRoot: string,
  stdout: string,
): {
  lines: string[];
  securityIssues: string[];
  debtIssueCount: number;
  issueCount: number;
} | null {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const lines: string[] = [];
  const securityIssues: string[] = [];
  let debtIssueCount = 0;

  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const match = item as AstGrepJsonMatch;
    const ruleId = match.ruleId?.trim() ?? "";
    const formatted = formatJsonMatch(targetRoot, match);
    lines.push(formatted);
    if (SECURITY_AST_RULE_IDS.has(ruleId)) {
      securityIssues.push(formatted);
    } else {
      debtIssueCount += 1;
    }
  }
  return { lines, securityIssues, debtIssueCount, issueCount: lines.length };
}

export function partitionAstGrepFindings(allLines: string[]): {
  securityIssues: string[];
  debtIssueCount: number;
  issueCount: number;
} {
  const securityIssues: string[] = [];
  let debtIssueCount = 0;
  let ruleHeaders = 0;

  for (const line of allLines) {
    const match = line.match(/^(?:error|warning)\[([^\]]+)\]/);
    if (!match?.[1]) continue;
    ruleHeaders += 1;
    const ruleId = match[1].trim();
    if (SECURITY_AST_RULE_IDS.has(ruleId)) securityIssues.push(line);
    else debtIssueCount += 1;
  }

  const issueCount = ruleHeaders > 0 ? ruleHeaders : Math.max(allLines.length, 1);
  if (ruleHeaders === 0) debtIssueCount = issueCount;
  return { securityIssues, debtIssueCount, issueCount };
}

export interface AstGrepScanOptions {
  strict?: boolean;
  changedFiles?: string[];
}

async function isRealAstGrepBinary(binPath: string): Promise<boolean> {
  try {
    const res = await runProcess([binPath, "--version"], { timeoutMs: 5_000 });
    return res.exitCode === 0 && /ast-grep/i.test(`${res.stdout}\n${res.stderr}`);
  } catch {
    return false;
  }
}

export async function resolveAstGrepBinary(targetRoot: string): Promise<string | null> {
  const targetLocal = await resolveLocalBin(targetRoot, "ast-grep");
  if (targetLocal) return targetLocal;
  const packageLocal = await resolveLocalBin(PACKAGE_ROOT, "ast-grep");
  if (packageLocal) return packageLocal;

  const astGrepPath = Bun.which("ast-grep");
  if (astGrepPath) return astGrepPath;

  // On Linux, /usr/bin/sg is shadow's switch-group binary, not ast-grep.
  const sgPath = Bun.which("sg");
  if (sgPath && (await isRealAstGrepBinary(sgPath))) return sgPath;
  return null;
}

const SCANNABLE_CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|svelte|astro|css|html|go)$/i;

async function filterExistingScanTargets(targetRoot: string, targets: string[]): Promise<string[]> {
  const existing: string[] = [];
  for (const rel of targets) {
    if (!SCANNABLE_CODE_EXT_RE.test(rel)) continue;
    if (await Bun.file(join(targetRoot, rel)).exists()) existing.push(rel);
  }
  return existing;
}

async function resolveMissingSgConfig(targetRoot: string, strict: boolean): Promise<AstGrepResult> {
  const isInitialized = await Bun.file(join(targetRoot, ".harness/AGENT.md")).exists();
  if (isInitialized && (strict || process.env.CI === "true")) {
    return {
      status: "fail",
      issues: [".harness/sgconfig.yml missing in initialized harness (fail-closed)"],
    };
  }
  return { status: "skipped", issues: [], reason: "no .harness/sgconfig.yml" };
}

export async function runAstGrepScan(
  targetRoot: string,
  options: AstGrepScanOptions = {},
): Promise<AstGrepResult> {
  const sgConfigRel = (await Bun.file(join(targetRoot, ".harness/sgconfig.yml")).exists())
    ? ".harness/sgconfig.yml"
    : ".harness/rules/sgconfig.yml";
  if (!(await Bun.file(join(targetRoot, sgConfigRel)).exists())) {
    return resolveMissingSgConfig(targetRoot, Boolean(options.strict));
  }

  const astGrepBin = await resolveAstGrepBinary(targetRoot);
  if (!astGrepBin) {
    const msg = "ast-grep binary not found (install @ast-grep/cli; never invoke Linux /usr/bin/sg)";
    if (options.strict || process.env.CI === "true") {
      return { status: "fail", issues: [msg], missingBinary: true };
    }
    return { status: "skipped", issues: [], reason: msg, missingBinary: true };
  }

  const scanTargets = options.changedFiles
    ? await filterExistingScanTargets(targetRoot, options.changedFiles)
    : ["."];
  if (options.changedFiles && scanTargets.length === 0) {
    return { status: "pass", issues: [] };
  }

  const res = await runProcess(
    [astGrepBin, "scan", "--config", sgConfigRel, "--json=compact", ...scanTargets],
    { cwd: targetRoot, timeoutMs: 30_000 },
  );
  if (res.exitCode === 0) return { status: "pass", issues: [] };

  const jsonParsed = parseAstGrepJsonFindings(targetRoot, res.stdout);
  if (jsonParsed && jsonParsed.lines.length > 0) {
    const maxShown = 25;
    const issues = jsonParsed.lines.slice(0, maxShown);
    if (jsonParsed.lines.length > maxShown) {
      issues.push(
        `(... ${jsonParsed.lines.length - maxShown} more finding(s) omitted; run 'ast-grep scan --config ${sgConfigRel}')`,
      );
    }
    return {
      status: "fail",
      issues,
      securityIssues: jsonParsed.securityIssues,
      issueCount: jsonParsed.issueCount,
      debtIssueCount: jsonParsed.debtIssueCount,
    };
  }

  const allLines = `${res.stdout}\n${res.stderr}`
    .split("\n")
    .map((line) => redactSecrets(line.trim()))
    .filter((line) => line.length > 0 && !line.startsWith("[warn]"));
  const { securityIssues, debtIssueCount, issueCount } = partitionAstGrepFindings(allLines);
  const lines = allLines.slice(0, 40);
  return {
    status: "fail",
    issues: lines.length > 0 ? lines : [`ast-grep exited with code ${res.exitCode}`],
    securityIssues,
    issueCount,
    debtIssueCount,
  };
}
