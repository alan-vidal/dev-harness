import { join } from "node:path";

export interface VerifyDiffOptions {
  agent: string;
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

const DESTRUCTIVE_SQL_RE = /\b(?:DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE\s+TABLE?)\b/i;

function normalizeRelPath(input: string): string {
  return input.replace(/\\/g, "/").replace(/^\.\//, "");
}

function globMatches(pattern: string, relPath: string): boolean {
  const cleanPattern = normalizeRelPath(pattern).replace(/\{\{[A-Z0-9_]+\}\}/g, "*");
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

async function readGitChangedFiles(targetRoot: string): Promise<string[]> {
  const proc = Bun.spawn(["git", "diff", "--name-only", "HEAD"], {
    cwd: targetRoot,
    stdout: "pipe",
    stderr: "ignore",
  });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (exitCode !== 0) return [];
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort();
}

async function readGitDiffText(targetRoot: string): Promise<string> {
  const proc = Bun.spawn(["git", "diff", "HEAD"], {
    cwd: targetRoot,
    stdout: "pipe",
    stderr: "ignore",
  });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return exitCode === 0 ? stdout : "";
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
    const isForbidden = forbiddenWrites.some((pat) => globMatches(pat, file));
    const isAllowed = writePermissions.some((pat) => globMatches(pat, file));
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
    for (const line of diffText.replace(/\r\n/g, "\n").split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++") && DESTRUCTIVE_SQL_RE.test(line)) {
        violations.push(
          `Destructive SQL detected in diff ('${line.slice(1).trim()}') without --approved-escalation ([ESCALATION_REQUIRED])`,
        );
      }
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
  const changedFiles = (options.files ?? (await readGitChangedFiles(targetRoot))).map(
    normalizeRelPath,
  );
  const diffText = options.diffText ?? (await readGitDiffText(targetRoot));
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
