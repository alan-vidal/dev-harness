import { join } from "node:path";

export interface VerifyDiffOptions {
  agent: string;
  module?: string;
  files?: string[];
  diffText?: string;
  approvedEscalation?: boolean;
}

const SENSITIVE_FOUNDATION_PATTERNS = [
  "shared/auth/**",
  "modules/core/**",
  "src/hooks.server.ts",
  "Dockerfile",
  "docker-compose.prod.yml",
] as const;

const DESTRUCTIVE_SQL_RE = /\b(?:DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE(?:\s+TABLE)?)\b/i;

function normalizeRelPath(input: string): string {
  return input.replace(/\\/g, "/").replace(/^\.\//, "");
}

function globMatches(pattern: string, relPath: string, moduleSlug?: string): boolean {
  let cleanPattern = normalizeRelPath(pattern);
  if (moduleSlug) {
    cleanPattern = cleanPattern.replaceAll("{{MODULE}}", moduleSlug);
  }
  cleanPattern = cleanPattern.replace(/\{\{[A-Z0-9_]+\}\}/g, "*");
  return new Bun.Glob(cleanPattern).match(normalizeRelPath(relPath));
}

function detectListSection(
  line: string,
  current: "write" | "forbidden" | null,
): "write" | "forbidden" | null {
  if (/^write_permissions\s*:/.test(line)) return "write";
  if (/^forbidden_writes\s*:/.test(line)) return "forbidden";
  if (/^[A-Za-z0-9_-]+\s*:/.test(line)) return null;
  return current;
}

export function extractPromptWriteLists(markdown: string): {
  writePermissions: string[];
  forbiddenWrites: string[];
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const endIdx = normalized.indexOf("\n---", 4);
  if (!normalized.startsWith("---\n") || endIdx === -1) {
    return { writePermissions: [], forbiddenWrites: [] };
  }
  const writePermissions: string[] = [];
  const forbiddenWrites: string[] = [];
  let active: "write" | "forbidden" | null = null;

  for (const line of normalized.slice(4, endIdx).split("\n")) {
    const next = detectListSection(line, active);
    if (next !== active) {
      active = next;
      continue;
    }
    const item = line
      .match(/^\s+-\s+(.+)$/)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "");
    if (!item || !active) continue;
    (active === "write" ? writePermissions : forbiddenWrites).push(item);
  }
  return { writePermissions, forbiddenWrites };
}

async function runGitLines(args: string[], cwd: string): Promise<string[]> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (exitCode !== 0) return [];
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function readGitChangedAndUntrackedFiles(targetRoot: string): Promise<string[]> {
  const [tracked, untracked] = await Promise.all([
    runGitLines(["diff", "--name-only", "HEAD"], targetRoot),
    runGitLines(["ls-files", "--others", "--exclude-standard"], targetRoot),
  ]);
  return [...new Set([...tracked, ...untracked])].sort();
}

async function readGitCombinedDiffText(targetRoot: string, files: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "diff", "HEAD"], {
    cwd: targetRoot,
    stdout: "pipe",
    stderr: "ignore",
  });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  const parts = [exitCode === 0 ? stdout : ""];

  // Also inspect full contents of untracked SQL files so new destructive migrations cannot bypass verify-diff.
  const untracked = new Set(
    await runGitLines(["ls-files", "--others", "--exclude-standard"], targetRoot),
  );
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

function collectDiffViolations(
  changedFiles: string[],
  diffText: string,
  writePermissions: string[],
  forbiddenWrites: string[],
  options: VerifyDiffOptions,
): string[] {
  const violations: string[] = [];
  for (const file of changedFiles) {
    const isForbidden = forbiddenWrites.some((pat) => globMatches(pat, file, options.module));
    const isAllowed = writePermissions.some((pat) => globMatches(pat, file, options.module));
    if (isForbidden || !isAllowed) {
      violations.push(
        `${file}: outside write_permissions or inside forbidden_writes for ${options.agent}`,
      );
    }
    if (
      !options.approvedEscalation &&
      SENSITIVE_FOUNDATION_PATTERNS.some((pat) => globMatches(pat, file))
    ) {
      violations.push(
        `${file}: sensitive auth/infra foundation modified without --approved-escalation ([ESCALATION_REQUIRED])`,
      );
    }
  }
  if (!options.approvedEscalation) {
    const addedBody = diffText
      .replace(/\r\n/g, "\n")
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .map((line) => line.slice(1))
      .join("\n");
    const match = addedBody.match(DESTRUCTIVE_SQL_RE);
    if (match?.[0]) {
      const compactSnippet = match[0].replace(/\s+/g, " ").trim();
      violations.push(
        `Destructive SQL detected in diff ('${compactSnippet}') without --approved-escalation ([ESCALATION_REQUIRED])`,
      );
    }
  }
  return violations;
}

export async function runVerifyDiff(
  targetRoot: string,
  options: VerifyDiffOptions,
): Promise<number> {
  const promptName = options.agent.endsWith(".md") ? options.agent : `${options.agent}.md`;
  const promptFile = Bun.file(join(targetRoot, ".harness/prompts", promptName));
  if (!(await promptFile.exists())) {
    console.error(`Unknown sub-agent prompt: .harness/prompts/${promptName}`);
    return 1;
  }

  const { writePermissions, forbiddenWrites } = extractPromptWriteLists(await promptFile.text());
  const changedFiles = (options.files ?? (await readGitChangedAndUntrackedFiles(targetRoot))).map(
    normalizeRelPath,
  );
  const diffText = options.diffText ?? (await readGitCombinedDiffText(targetRoot, changedFiles));
  const violations = collectDiffViolations(
    changedFiles,
    diffText,
    writePermissions,
    forbiddenWrites,
    options,
  );

  if (violations.length > 0) {
    console.error(`verify-diff FAIL for ${options.agent} (${violations.length} violation(s)):`);
    for (const v of violations) console.error(`  - ${v}`);
    return 1;
  }

  console.log(
    `verify-diff PASS for ${options.agent} (${changedFiles.length} file(s) within authorized scope).`,
  );
  return 0;
}
