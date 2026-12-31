import { join } from "node:path";
import type { AstGrepResult } from "./ast-grep.ts";
import { lineAtOffset } from "./line-utils.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

export function reportSection(
  label: string,
  passMsg: string,
  issues: string[],
  failures: string[],
): void {
  if (issues.length === 0) {
    console.log(`  [PASS] ${label} (${passMsg})`);
    return;
  }
  console.log(`  [FAIL] ${label} (${issues.length} issue(s))`);
  for (const issue of issues.slice(0, 25)) console.log(`         - ${issue}`);
  if (issues.length > 25)
    console.log(`         - (... ${issues.length - 25} more issue(s) omitted)`);
  failures.push(...issues);
}

export function printWarnings(label: string, warnings: string[]): void {
  if (warnings.length === 0) return;
  console.log(`  [WARN] ${label} (${warnings.length} item(s))`);
  for (const w of warnings) console.log(`         - ${w}`);
}

function reportAstGrepFailure(
  sgResult: AstGrepResult,
  ratchetActive: boolean,
  failures: string[],
): void {
  const secIssues = sgResult.securityIssues ?? [];
  if (secIssues.length > 0) {
    reportSection(
      "ast-grep security blockers (never ratcheted)",
      "0 critical AST blockers",
      secIssues,
      failures,
    );
  }
  const debtCount = sgResult.debtIssueCount ?? 0;
  if (ratchetActive && !sgResult.missingBinary) {
    if (debtCount > 0) {
      console.log(
        `  [WARN] ast-grep YAML rules (${debtCount} non-security baseline finding(s) tracked by debt-budget.json)`,
      );
    }
    return;
  }
  const nonSec = sgResult.issues.filter(
    (line) => !secIssues.includes(line) && !line.startsWith("(... "),
  );
  if (nonSec.length > 0) {
    reportSection("ast-grep YAML rules", "", nonSec, failures);
    const omittedHint = sgResult.issues.find((line) => line.startsWith("(... "));
    if (omittedHint && nonSec.length <= 25) console.log(`         - ${omittedHint}`);
  }
}

export function reportAstGrepResult(
  sgResult: AstGrepResult,
  ratchetActive: boolean,
  failures: string[],
): void {
  if (sgResult.status === "pass") {
    console.log("  [PASS] ast-grep YAML rules (.harness/sgconfig.yml)");
  } else if (sgResult.status === "fail") {
    reportAstGrepFailure(sgResult, ratchetActive, failures);
  } else {
    console.log(`  [WARN] ast-grep YAML rules skipped (${sgResult.reason})`);
  }
}

const EXTERNAL_ACTION_RE = /^\s*(?:-\s*)?uses:\s*["']?([^"'\s#]+)["']?/gm;
const SHA40_PIN_RE = /@[0-9a-f]{40}$/i;
const DOCKER_SHA256_RE = /@sha256:[0-9a-f]{64}$/i;
const INCIDENT_SLA_MS = 72 * 3_600_000;

function checkSingleActionRef(
  relPath: string,
  content: string,
  match: RegExpMatchArray,
): string | null {
  const ref = match[1] ?? "";
  if (!ref || ref.startsWith("./")) return null;
  const line = lineAtOffset(content, match.index ?? 0);
  if (ref.startsWith("docker://")) {
    return DOCKER_SHA256_RE.test(ref)
      ? null
      : `${relPath}:${line}: unpinned docker action '${ref}' (pin to an immutable @sha256:<digest>)`;
  }
  return SHA40_PIN_RE.test(ref)
    ? null
    : `${relPath}:${line}: unpinned GitHub Action '${ref}' (pin to an immutable 40-char commit SHA)`;
}

export async function checkPinnedWorkflowActions(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  const files = [
    ...(await listSortedGlob(".github/workflows/*.{yml,yaml}", targetRoot)),
    ...(await listSortedGlob(".github/actions/**/action.{yml,yaml}", targetRoot)),
  ];
  for (const relPath of files) {
    const content = await Bun.file(join(targetRoot, relPath)).text();
    for (const match of content.matchAll(EXTERNAL_ACTION_RE)) {
      const issue = checkSingleActionRef(relPath, content, match);
      if (issue) issues.push(issue);
    }
  }
  return issues;
}

function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 127) return true;
  }
  return false;
}

interface LexState {
  inBlock: boolean;
  quote: string | null;
  buf: string;
  comments: string[];
}

function stepBlockChar(ch: string, next: string, i: number, st: LexState): number {
  if (ch === "*" && next === "/") {
    st.comments.push(st.buf);
    st.buf = "";
    st.inBlock = false;
    return i + 2;
  }
  st.buf += ch;
  return i + 1;
}

function stepLexChar(line: string, i: number, st: LexState): number {
  const ch = line[i] ?? "";
  const next = line[i + 1] ?? "";
  if (st.inBlock) return stepBlockChar(ch, next, i, st);
  if (st.quote !== null) {
    if (ch === "\\") return i + 2;
    if (ch === st.quote) st.quote = null;
    return i + 1;
  }
  if (ch === "'" || ch === '"' || ch === "`") {
    st.quote = ch;
    return i + 1;
  }
  if (ch === "/" && next === "/") {
    st.comments.push(line.slice(i));
    return line.length;
  }
  if (ch === "/" && next === "*") {
    st.inBlock = true;
    st.buf = "";
    return i + 2;
  }
  return i + 1;
}

function scanLineComments(
  line: string,
  state: { inBlock: boolean },
): { comments: string[]; nextInBlock: boolean } {
  const st: LexState = { inBlock: state.inBlock, quote: null, buf: "", comments: [] };
  let i = 0;
  while (i < line.length) i = stepLexChar(line, i, st);
  if (st.inBlock && st.buf) st.comments.push(st.buf);
  return { comments: st.comments, nextInBlock: st.inBlock };
}

function findNonAsciiCommentLines(source: string): number[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const bad: number[] = [];
  const state = { inBlock: false };
  for (let i = 0; i < lines.length; i += 1) {
    const { comments, nextInBlock } = scanLineComments(lines[i] ?? "", state);
    state.inBlock = nextInBlock;
    if (comments.some(hasNonAscii)) bad.push(i + 1);
  }
  return bad;
}

function recordAsciiFileIssues(relPath: string, badLines: number[], issues: string[]): void {
  for (const line of badLines.slice(0, 5)) {
    issues.push(
      `${relPath}:${line}: non-ASCII character in comment (comments must be ASCII-only English)`,
    );
  }
  if (badLines.length > 5) {
    issues.push(`${relPath}: ${badLines.length - 5} additional non-ASCII comment line(s)`);
  }
}

export async function checkAsciiComments(
  targetRoot: string,
  changedFiles?: Set<string>,
  extraPatterns: readonly string[] = [],
): Promise<string[]> {
  const issues: string[] = [];
  const patterns = [
    "src/**/*.{ts,js}",
    "frontend/src/**/*.{ts,js}",
    "modules/**/*.{ts,js}",
    "shared/**/*.{ts,js}",
    "internal/**/*.go",
    "cmd/**/*.go",
    ...extraPatterns,
  ];
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (seen.has(relPath) || (changedFiles && !changedFiles.has(relPath))) continue;
      seen.add(relPath);
      const content = await Bun.file(join(targetRoot, relPath)).text();
      recordAsciiFileIssues(relPath, findNonAsciiCommentLines(content), issues);
    }
  }
  return issues;
}

export async function checkModuleTasksConvergence(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  for (const relPath of await listSortedGlob("docs/specs/*.tasks.md", targetRoot)) {
    const content = await Bun.file(join(targetRoot, relPath)).text();
    const isConverged = /^\s*status:\s*["']?converged["']?/m.test(content);
    const openTasks = content
      .replace(/\r\n/g, "\n")
      .split("\n")
      .filter((line) => /^\s*-\s*\[\s\]\s+/.test(line)).length;
    if (isConverged && openTasks > 0) {
      issues.push(
        `${relPath}: marked status 'converged' but still has ${openTasks} unchecked task(s) ('- [ ]')`,
      );
    } else if (!isConverged && openTasks > 0) {
      issues.push(
        `${relPath}: ${openTasks} unfinished tactical task(s) (complete and set status: "converged" before strict handoff)`,
      );
    }
  }
  return issues;
}

async function readIncidentRecord(
  absPath: string,
): Promise<{ ticket: string; recordedAt: number } | null> {
  try {
    const parsed: unknown = await Bun.file(absPath).json();
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    const ticket = typeof obj.ticket === "string" ? obj.ticket.toLowerCase() : "";
    const recordedAt = typeof obj.recordedAt === "string" ? Date.parse(obj.recordedAt) : Number.NaN;
    return ticket && !Number.isNaN(recordedAt) ? { ticket, recordedAt } : null;
  } catch {
    return null;
  }
}

export async function checkIncidentPostMortemSla(
  targetRoot: string,
  nowMs = Date.now(),
): Promise<string[]> {
  const issues: string[] = [];
  const decisions = (await listSortedGlob(".harness/memory/decisions/*.md", targetRoot)).map((p) =>
    p.toLowerCase(),
  );
  for (const rel of await listSortedGlob(".harness/memory/escalations/INC-*.json", targetRoot)) {
    const rec = await readIncidentRecord(join(targetRoot, rel));
    if (!rec || nowMs - rec.recordedAt <= INCIDENT_SLA_MS) continue;
    if (!decisions.some((d) => d.includes(rec.ticket))) {
      const hours = Math.round((nowMs - rec.recordedAt) / 3_600_000);
      issues.push(
        `${rel}: INCIDENT_PATH ticket '${rec.ticket.toUpperCase()}' exceeded 72h post-mortem SLA (${hours}h elapsed) without ADR in .harness/memory/decisions/*${rec.ticket}*.md`,
      );
    }
  }
  return issues;
}

export async function runHygieneChecks(params: {
  targetRoot: string;
  strict: boolean;
  changedSet?: Set<string>;
  report: (label: string, passMsg: string, issues: string[], failures: string[]) => void;
  failures: string[];
}): Promise<void> {
  const { targetRoot, strict, changedSet, report, failures } = params;
  if (!changedSet) {
    const pinnedIssues = await checkPinnedWorkflowActions(targetRoot);
    if (pinnedIssues.length > 0) {
      report("Pinned GitHub Actions (SHA-40)", "", pinnedIssues, failures);
    }
  }
  if (!strict) return;
  if (!changedSet) {
    const taskIssues = await checkModuleTasksConvergence(targetRoot);
    if (taskIssues.length > 0) {
      report("Module tactical tasks convergence", "", taskIssues, failures);
    }
    const slaIssues = await checkIncidentPostMortemSla(targetRoot);
    if (slaIssues.length > 0) {
      report("Incident 72h post-mortem ADR SLA", "", slaIssues, failures);
    }
  }
  const asciiIssues = await checkAsciiComments(targetRoot, changedSet);
  if (asciiIssues.length > 0) {
    report("ASCII-only English comments", "", asciiIssues, failures);
  }
}
