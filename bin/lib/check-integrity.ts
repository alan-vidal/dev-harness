import { basename, join, relative, resolve } from "node:path";
import { extractFrontmatterReferences, type FrontmatterReference } from "./frontmatter.ts";
import { evaluateGitignoreDirectoryStatus, pathExists } from "./fs-ops.ts";
import { isLessonRecord } from "./learn.ts";
import {
  COLD_START_MAX_TOKENS,
  getFilesForLevel,
  type InstallLevel,
  LINE_BUDGETS,
  OPTIONAL_RUNTIME_ARTIFACTS,
  SCOPED_RULE_MAX_BULLETS,
  SCOPED_RULE_MAX_LINES,
} from "./manifest.ts";
import { listSortedGlob, scanSecretsInFiles } from "./scan-sql-secrets.ts";

const L1_OPTIONAL_OMITTED_REFS = new Set([
  "ARCHITECTURE.md",
  "DATABASE_BACKUP.md",
  "PRD_MODULO.md",
  "PRD_TASKS.md",
  "WIKI_MEMORY.md",
  "SA_BUILDER.md",
  "SA_AUDITOR.md",
  "DECISIONS.md",
  "EXEMPLARS.md",
]);

function shouldSkipReference(rawPath: string, level: InstallLevel): boolean {
  if (!rawPath || /^(?:none|true|false|null|~)\b/i.test(rawPath)) return true;
  if (rawPath.includes("{{") || rawPath.includes("[")) return true;
  const candidate = (rawPath.split(/\s+\(/)[0] ?? "").trim();
  const base = basename(candidate);
  if (OPTIONAL_RUNTIME_ARTIFACTS.has(base)) return true;
  return level === "l1" && L1_OPTIONAL_OMITTED_REFS.has(base);
}

export async function checkRequiredFiles(
  targetRoot: string,
  level: InstallLevel,
): Promise<string[]> {
  const set = getFilesForLevel(level);
  const missing: string[] = [];
  for (const relPath of [...set.governance, ...set.project]) {
    if (!(await Bun.file(join(targetRoot, relPath)).exists())) {
      missing.push(`Missing required file: ${relPath}`);
    }
  }
  return missing;
}

async function verifyFileReferences(params: {
  targetRoot: string;
  relFile: string;
  references: FrontmatterReference[];
  level: InstallLevel;
  issues: string[];
}): Promise<number> {
  let verified = 0;
  for (const ref of params.references) {
    if (shouldSkipReference(ref.rawPath, params.level)) continue;
    const cleanPath = (ref.rawPath.split(/\s+\(/)[0] ?? "").trim();
    const resolvedRef = resolve(params.targetRoot, cleanPath);
    if (relative(params.targetRoot, resolvedRef).startsWith("..")) {
      params.issues.push(`${params.relFile}: ${ref.key} -> ${ref.rawPath} escapes project root`);
      continue;
    }
    verified += 1;
    if (!(await pathExists(resolvedRef))) {
      params.issues.push(`${params.relFile}: ${ref.key} -> ${ref.rawPath} (target does not exist)`);
    }
  }
  return verified;
}

export async function checkFrontmatterIntegrity(
  targetRoot: string,
  level: InstallLevel,
  changedFiles?: Set<string>,
): Promise<{ issues: string[]; audited: number; verified: number }> {
  const filesToAudit = new Set<string>([
    "AGENTS.md",
    "DESIGN.md",
    "docs/PRD.md",
    ".harness/AGENT.md",
    ".harness/AGENT_STATE.md",
  ]);
  for (const pattern of [
    ".harness/contracts/*.md",
    ".harness/prompts/*.md",
    ".harness/memory/rules/*.md",
  ]) {
    for (const match of await listSortedGlob(pattern, targetRoot)) filesToAudit.add(match);
  }

  const issues: string[] = [];
  let audited = 0;
  let verified = 0;
  for (const relFile of [...filesToAudit].sort()) {
    if (changedFiles && !changedFiles.has(relFile)) continue;
    const file = Bun.file(join(targetRoot, relFile));
    if (!(await file.exists())) continue;
    audited += 1;
    const { hasFrontmatter, references } = extractFrontmatterReferences(await file.text());
    if (!hasFrontmatter) {
      issues.push(`${relFile}: missing or malformed YAML frontmatter`);
      continue;
    }
    verified += await verifyFileReferences({ targetRoot, relFile, references, level, issues });
  }
  return { issues, audited, verified };
}

export async function checkTokenBudgets(
  targetRoot: string,
): Promise<{ issues: string[]; coldStartTokens: number }> {
  const issues: string[] = [];
  let coldStartChars = 0;

  for (const [relPath, maxLines] of Object.entries(LINE_BUDGETS)) {
    const file = Bun.file(join(targetRoot, relPath));
    if (!(await file.exists())) continue;
    const text = await file.text();
    const lines = text.replace(/\r\n/g, "\n").split("\n").length;
    if (lines > maxLines) {
      issues.push(`${relPath}: ${lines} lines exceeds budget of ${maxLines} lines`);
    }
    if (relPath === "AGENTS.md" || relPath === ".harness/AGENT_STATE.md") {
      coldStartChars += text.length;
    }
  }

  for (const relPath of await listSortedGlob(".harness/memory/rules/*.md", targetRoot)) {
    const allLines = (await Bun.file(join(targetRoot, relPath)).text())
      .replace(/\r\n/g, "\n")
      .split("\n");
    if (allLines.length > SCOPED_RULE_MAX_LINES) {
      issues.push(
        `${relPath}: ${allLines.length} lines exceeds scoped rule budget (${SCOPED_RULE_MAX_LINES})`,
      );
    }
    const bullets = allLines.filter((line) => /^\s*-\s+/.test(line)).length;
    if (bullets > SCOPED_RULE_MAX_BULLETS) {
      issues.push(
        `${relPath}: ${bullets} bullets exceeds max_bullets (${SCOPED_RULE_MAX_BULLETS})`,
      );
    }
  }

  const coldStartTokens = Math.ceil(coldStartChars / 4);
  if (coldStartTokens > COLD_START_MAX_TOKENS) {
    issues.push(
      `Cold-start estimate (${coldStartTokens} tokens) exceeds ceiling of ${COLD_START_MAX_TOKENS} tokens`,
    );
  }
  return { issues, coldStartTokens };
}

export async function checkGitignorePolicy(
  targetRoot: string,
  databaseEngine = "postgresql",
): Promise<string[]> {
  const gitignoreFile = Bun.file(join(targetRoot, ".gitignore"));
  if (!(await gitignoreFile.exists())) {
    return [".gitignore is missing (must exclude `.agents/`, `docs/raw/private/`, and `.env`)"];
  }
  const text = await gitignoreFile.text();
  const issues: string[] = [];
  if (!evaluateGitignoreDirectoryStatus(text, ".agents")) {
    issues.push(".gitignore must exclude `.agents/`");
  }
  if (evaluateGitignoreDirectoryStatus(text, ".harness")) {
    issues.push(".gitignore excludes `.harness/`, which must stay tracked in Git");
  }
  if (!evaluateGitignoreDirectoryStatus(text, "docs/raw/private")) {
    issues.push(".gitignore must exclude `docs/raw/private/` (contains private/PII raw sources)");
  }
  if (!evaluateGitignoreDirectoryStatus(text, ".env")) {
    issues.push(".gitignore must exclude `.env` (never commit environment secrets)");
  }
  if (databaseEngine !== "none") {
    for (const pat of ["*.dump", "*.bak"]) {
      if (!evaluateGitignoreDirectoryStatus(text, pat)) {
        issues.push(`.gitignore must exclude \`${pat}\` (prevent committing database backups)`);
      }
    }
  }
  return issues;
}

async function checkJsonlLessonsFile(targetRoot: string, issues: string[]): Promise<void> {
  const inboxFile = Bun.file(join(targetRoot, ".harness/memory/lessons.jsonl"));
  if (!(await inboxFile.exists())) return;
  const lines = (await inboxFile.text()).replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isLessonRecord(parsed)) {
        issues.push(
          `.harness/memory/lessons.jsonl:${i + 1}: invalid lesson schema (requires id, layer, trigger, anti_pattern, pattern, count, status, promotion_target)`,
        );
      }
    } catch {
      issues.push(`.harness/memory/lessons.jsonl:${i + 1}: malformed JSONL record`);
    }
  }
}

export async function checkLessonsInbox(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  await checkJsonlLessonsFile(targetRoot, issues);
  for (const relPath of await listSortedGlob(".harness/memory/lessons/*.json", targetRoot)) {
    try {
      const parsed: unknown = await Bun.file(join(targetRoot, relPath)).json();
      if (!isLessonRecord(parsed)) {
        issues.push(
          `${relPath}: invalid lesson schema (requires id, layer, trigger, anti_pattern, pattern, count, status, promotion_target)`,
        );
      }
    } catch {
      issues.push(`${relPath}: malformed JSON lesson record`);
    }
  }
  return issues;
}

export async function checkDecisionsIntegrity(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  for (const relPath of await listSortedGlob(".harness/memory/decisions/*.md", targetRoot)) {
    const text = await Bun.file(join(targetRoot, relPath)).text();
    const missing: string[] = [];
    if (!/\bdate\s*:/i.test(text)) missing.push("Date");
    if (!/\bstatus\s*:/i.test(text)) missing.push("Status");
    if (!/\bdecision\s*:/i.test(text)) missing.push("Decision");
    if (!/\b(?:reason|trade-?offs?|consequences)\s*:/i.test(text)) {
      missing.push("Reason/Trade-offs");
    }
    if (missing.length > 0) {
      issues.push(`${relPath}: ADR missing required field(s): ${missing.join(", ")}`);
    }
  }
  return issues;
}

export async function checkWikiIntegrity(
  targetRoot: string,
): Promise<{ issues: string[]; checkedLinks: number; scannedFiles: number }> {
  const issues: string[] = [];
  let checkedLinks = 0;
  const wikiIndexFile = Bun.file(join(targetRoot, "docs/wiki/index.md"));
  if (await wikiIndexFile.exists()) {
    const indexText = await wikiIndexFile.text();
    for (const match of indexText.matchAll(/\[[^\]]+\]\((\.?\/?[^)#\s]+\.md)\)/g)) {
      const linkTarget = match[1] ?? "";
      if (!linkTarget || /^https?:\/\//i.test(linkTarget)) continue;
      checkedLinks += 1;
      const resolvedLink = resolve(join(targetRoot, "docs/wiki"), linkTarget);
      if (relative(targetRoot, resolvedLink).startsWith("..")) {
        issues.push(`docs/wiki/index.md: link '${linkTarget}' escapes project root`);
      } else if (!(await pathExists(resolvedLink))) {
        issues.push(`docs/wiki/index.md: broken wiki link '${linkTarget}'`);
      }
    }
  }
  const scannedFiles = await scanSecretsInFiles({
    targetRoot,
    patterns: ["docs/wiki/**/*.md", "docs/raw/public/**/*"],
    issues,
  });
  return { issues, checkedLinks, scannedFiles };
}
