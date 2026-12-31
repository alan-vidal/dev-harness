import { join } from "node:path";
import { lineAtOffset } from "./line-utils.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

const EXTERNAL_ACTION_RE = /^\s*(?:-\s*)?uses:\s*["']?([^"'\s#]+)["']?/gm;
const SHA40_PIN_RE = /@[0-9a-f]{40}$/i;

export async function checkPinnedWorkflowActions(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  for (const relPath of await listSortedGlob(".github/workflows/*.{yml,yaml}", targetRoot)) {
    const content = await Bun.file(join(targetRoot, relPath)).text();
    for (const match of content.matchAll(EXTERNAL_ACTION_RE)) {
      const ref = match[1] ?? "";
      if (!ref || ref.startsWith("./") || ref.startsWith("docker://")) continue;
      if (!SHA40_PIN_RE.test(ref)) {
        const line = lineAtOffset(content, match.index ?? 0);
        issues.push(
          `${relPath}:${line}: unpinned GitHub Action '${ref}' (pin to an immutable 40-char commit SHA)`,
        );
      }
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

function extractCommentSegment(
  line: string,
  inBlock: boolean,
): { comment: string; nextInBlock: boolean } {
  if (inBlock) {
    const endIdx = line.indexOf("*/");
    return {
      comment: endIdx === -1 ? line : line.slice(0, endIdx),
      nextInBlock: endIdx === -1,
    };
  }
  const trimmed = line.trim();
  if (trimmed.startsWith("//")) return { comment: trimmed, nextInBlock: false };
  if (trimmed.startsWith("/*")) {
    const endIdx = trimmed.indexOf("*/", 2);
    return {
      comment: endIdx === -1 ? trimmed : trimmed.slice(0, endIdx),
      nextInBlock: endIdx === -1,
    };
  }
  const inlineIdx = line.search(/(?<!:)\/\//);
  return { comment: inlineIdx === -1 ? "" : line.slice(inlineIdx), nextInBlock: false };
}

function findNonAsciiCommentLines(source: string): number[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const bad: number[] = [];
  let inBlock = false;
  for (let i = 0; i < lines.length; i += 1) {
    const { comment, nextInBlock } = extractCommentSegment(lines[i] ?? "", inBlock);
    inBlock = nextInBlock;
    if (comment && hasNonAscii(comment)) bad.push(i + 1);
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
  }
  const asciiIssues = await checkAsciiComments(targetRoot, changedSet);
  if (asciiIssues.length > 0) {
    report("ASCII-only English comments", "", asciiIssues, failures);
  }
}
