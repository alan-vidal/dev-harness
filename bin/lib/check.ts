import { basename, join, relative, resolve } from "node:path";
import {
  checkArchitectureBoundaries,
  checkGate2BFoundations,
  listSortedGlob,
  scanSecretsInFiles,
} from "./arch-scan.ts";
import { runAstGrepScan } from "./ast-grep.ts";
import {
  checkExemplarsIntegrity,
  checkHarnessVersionDrift,
  checkMemoryFreshness,
  checkSunsetDates,
  evaluateDebtRatchet,
} from "./debt.ts";
import { detectInstalledLevel, evaluateGitignoreDirectoryStatus, pathExists } from "./fs-ops.ts";
import {
  CHECKED_FRONTMATTER_KEYS,
  COLD_START_MAX_TOKENS,
  getFilesForLevel,
  type InstallLevel,
  LINE_BUDGETS,
  OPTIONAL_RUNTIME_ARTIFACTS,
  SCOPED_RULE_MAX_BULLETS,
  SCOPED_RULE_MAX_LINES,
} from "./manifest.ts";
import { readGitChangedAndUntrackedFiles } from "./verify-diff.ts";

interface FrontmatterReference {
  key: string;
  rawPath: string;
}

export interface CheckOptions {
  arch: boolean;
  strict?: boolean;
  changed?: boolean;
  snapshotDebt?: boolean;
}

const L1_OPTIONAL_OMITTED_REFS = new Set([
  "ARCHITECTURE.md",
  "PRD_MODULO.md",
  "PRD_TASKS.md",
  "WIKI_MEMORY.md",
  "SA_BUILDER.md",
  "SA_AUDITOR.md",
  "DECISIONS.md",
  "EXEMPLARS.md",
]);

function stripYamlValue(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  } else {
    const commentIdx = cleaned.indexOf(" #");
    if (commentIdx !== -1) cleaned = cleaned.slice(0, commentIdx).trim();
  }
  return cleaned;
}

function parseIndentedFrontmatterLine(
  line: string,
  activeTopKey: string,
  references: FrontmatterReference[],
): void {
  const listMatch = line.match(/^\s+-\s+(.+)$/);
  if (listMatch?.[1]) {
    const val = stripYamlValue(listMatch[1]);
    if (val.length > 0) references.push({ key: activeTopKey, rawPath: val });
    return;
  }
  const mapMatch = line.match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
  if (mapMatch?.[1] && mapMatch[2]) {
    const val = stripYamlValue(mapMatch[2]);
    if (val.length > 0) references.push({ key: `${activeTopKey}.${mapMatch[1]}`, rawPath: val });
  }
}

function parseFrontmatterLine(
  line: string,
  activeTopKey: string | null,
  references: FrontmatterReference[],
): string | null {
  const topMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
  if (topMatch?.[1]) {
    const key = topMatch[1];
    if (!CHECKED_FRONTMATTER_KEYS.has(key)) return null;
    const inlineValue = stripYamlValue(topMatch[2] ?? "");
    if (inlineValue.length > 0) {
      references.push({ key, rawPath: inlineValue });
      return null;
    }
    return key;
  }
  if (activeTopKey && /^\s+/.test(line)) {
    parseIndentedFrontmatterLine(line, activeTopKey, references);
  }
  return activeTopKey;
}

export function extractFrontmatterReferences(markdown: string): {
  hasFrontmatter: boolean;
  references: FrontmatterReference[];
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { hasFrontmatter: false, references: [] };
  const endMarkerIdx = normalized.indexOf("\n---", 4);
  if (endMarkerIdx === -1) return { hasFrontmatter: false, references: [] };

  const references: FrontmatterReference[] = [];
  let activeTopKey: string | null = null;
  for (const line of normalized.slice(4, endMarkerIdx).split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    activeTopKey = parseFrontmatterLine(line, activeTopKey, references);
  }
  return { hasFrontmatter: true, references };
}

function shouldSkipReference(rawPath: string, level: InstallLevel): boolean {
  if (!rawPath || /^(?:none|true|false|null|~)\b/i.test(rawPath)) return true;
  if (rawPath.includes("{{") || rawPath.includes("[")) return true;
  const candidate = (rawPath.split(/\s+\(/)[0] ?? "").trim();
  const base = basename(candidate);
  if (OPTIONAL_RUNTIME_ARTIFACTS.has(base)) return true;
  return level === "l1" && L1_OPTIONAL_OMITTED_REFS.has(base);
}

async function isMultitenancyEnabled(targetRoot: string): Promise<boolean> {
  const stateFile = Bun.file(join(targetRoot, ".harness/AGENT_STATE.md"));
  if (!(await stateFile.exists())) return false;
  return /^multitenancy:\s*true\b/m.test(await stateFile.text());
}

async function checkRequiredFiles(targetRoot: string, level: InstallLevel): Promise<string[]> {
  const set = getFilesForLevel(level);
  const missing: string[] = [];
  for (const relPath of [...set.governance, ...set.project]) {
    if (!(await Bun.file(join(targetRoot, relPath)).exists())) {
      missing.push(`Missing required file: ${relPath}`);
    }
  }
  return missing;
}

async function verifyFileReferences(
  targetRoot: string,
  relFile: string,
  references: FrontmatterReference[],
  level: InstallLevel,
  issues: string[],
): Promise<number> {
  let verified = 0;
  for (const ref of references) {
    if (shouldSkipReference(ref.rawPath, level)) continue;
    const cleanPath = (ref.rawPath.split(/\s+\(/)[0] ?? "").trim();
    const resolvedRef = resolve(targetRoot, cleanPath);
    if (relative(targetRoot, resolvedRef).startsWith("..")) {
      issues.push(`${relFile}: ${ref.key} -> ${ref.rawPath} escapes project root`);
      continue;
    }
    verified += 1;
    if (!(await pathExists(resolvedRef))) {
      issues.push(`${relFile}: ${ref.key} -> ${ref.rawPath} (target does not exist)`);
    }
  }
  return verified;
}

async function checkFrontmatterIntegrity(
  targetRoot: string,
  level: InstallLevel,
): Promise<{ issues: string[]; audited: number; verified: number }> {
  const filesToAudit = new Set<string>([
    "AGENTS.md",
    "DESIGN.md",
    "docs/PRD.md",
    ".harness/AGENT.md",
    ".harness/AGENT_STATE.md",
    ".harness/memory/CURRENT_HANDOFF.md",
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
    const file = Bun.file(join(targetRoot, relFile));
    if (!(await file.exists())) continue;
    audited += 1;
    const { hasFrontmatter, references } = extractFrontmatterReferences(await file.text());
    if (!hasFrontmatter) {
      issues.push(`${relFile}: missing or malformed YAML frontmatter`);
      continue;
    }
    verified += await verifyFileReferences(targetRoot, relFile, references, level, issues);
  }
  return { issues, audited, verified };
}

async function checkTokenBudgets(
  targetRoot: string,
): Promise<{ issues: string[]; coldStartTokens: number }> {
  const issues: string[] = [];
  let coldStartChars = 0;

  for (const [relPath, maxLines] of Object.entries(LINE_BUDGETS)) {
    const file = Bun.file(join(targetRoot, relPath));
    if (!(await file.exists())) continue;
    const text = await file.text();
    const lines = text.replace(/\r\n/g, "\n").split("\n").length;
    if (lines > maxLines)
      issues.push(`${relPath}: ${lines} lines exceeds budget of ${maxLines} lines`);
    if (relPath === "AGENTS.md" || relPath === ".harness/AGENT_STATE.md")
      coldStartChars += text.length;
  }

  for (const relPath of await listSortedGlob(".harness/memory/rules/*.md", targetRoot)) {
    const text = await Bun.file(join(targetRoot, relPath)).text();
    const allLines = text.replace(/\r\n/g, "\n").split("\n");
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

async function checkGitignorePolicy(targetRoot: string): Promise<string[]> {
  const gitignoreFile = Bun.file(join(targetRoot, ".gitignore"));
  if (!(await gitignoreFile.exists())) {
    return [".gitignore is missing (must exclude `.agents/`, `docs/raw/private/`, and `.env`)"];
  }
  const text = await gitignoreFile.text();
  const issues: string[] = [];
  if (!evaluateGitignoreDirectoryStatus(text, ".agents"))
    issues.push(".gitignore must exclude `.agents/`");
  if (evaluateGitignoreDirectoryStatus(text, ".harness")) {
    issues.push(".gitignore excludes `.harness/`, which must stay tracked in Git");
  }
  if (!evaluateGitignoreDirectoryStatus(text, "docs/raw/private")) {
    issues.push(".gitignore must exclude `docs/raw/private/` (contains private/PII raw sources)");
  }
  if (!evaluateGitignoreDirectoryStatus(text, ".env")) {
    issues.push(".gitignore must exclude `.env` (never commit environment secrets)");
  }
  return issues;
}

async function checkLessonsInbox(targetRoot: string): Promise<string[]> {
  const inboxFile = Bun.file(join(targetRoot, ".harness/memory/lessons.jsonl"));
  if (!(await inboxFile.exists())) return [];
  const issues: string[] = [];
  const lines = (await inboxFile.text()).replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.id !== "string" || typeof parsed.count !== "number") {
        issues.push(
          `.harness/memory/lessons.jsonl:${i + 1}: missing required string 'id' or numeric 'count'`,
        );
      }
    } catch {
      issues.push(`.harness/memory/lessons.jsonl:${i + 1}: malformed JSONL record`);
    }
  }
  return issues;
}

async function checkWikiIntegrity(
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
  const scannedFiles = await scanSecretsInFiles(
    targetRoot,
    ["docs/wiki/**/*.md", "docs/raw/public/**/*"],
    issues,
  );
  return { issues, checkedLinks, scannedFiles };
}

function reportSection(label: string, passMsg: string, issues: string[], failures: string[]): void {
  if (issues.length === 0) {
    console.log(`  [PASS] ${label} (${passMsg})`);
    return;
  }
  console.log(`  [FAIL] ${label} (${issues.length} issue(s))`);
  for (const issue of issues) {
    console.log(`         - ${issue}`);
    failures.push(issue);
  }
}

async function runArchSection(
  targetRoot: string,
  level: InstallLevel,
  options: CheckOptions,
  failures: string[],
): Promise<void> {
  const changed = Boolean(options.changed);
  const changedList = changed ? await readGitChangedAndUntrackedFiles(targetRoot) : undefined;
  const changedSet = changedList ? new Set(changedList) : undefined;
  const multitenancy = await isMultitenancyEnabled(targetRoot);

  const arch = await checkArchitectureBoundaries(targetRoot, {
    changedFiles: changedSet,
    multitenancy,
  });
  const gate2bWarnings =
    level === "full" && (await Bun.file(join(targetRoot, "src/hooks.server.ts")).exists())
      ? await checkGate2BFoundations(targetRoot)
      : [];
  const allWarnings = [...arch.warnings, ...gate2bWarnings];

  const ratchet = await evaluateDebtRatchet(
    targetRoot,
    { archIssues: arch.issues.length, softWarnings: allWarnings.length },
    Boolean(options.snapshotDebt),
  );

  // When a debt-budget ratchet exists (or is snapshotted), enforce ceiling instead of raw legacy count.
  const hasBudgetFile = await Bun.file(join(targetRoot, ".harness/debt-budget.json")).exists();
  const label = changed
    ? "Architecture boundaries (--arch --changed)"
    : "Architecture boundaries (--arch)";
  if (hasBudgetFile && !changed) {
    reportSection(
      "Debt ratchet (.harness/debt-budget.json)",
      ratchet.message ?? "active",
      ratchet.issues,
      failures,
    );
  } else {
    reportSection(
      label,
      `${arch.scannedFiles} source file(s) verified, DAG acyclic`,
      arch.issues,
      failures,
    );
  }

  if (allWarnings.length > 0) {
    console.log(
      `  [WARN] Soft architecture, Gate 2B & caching warnings (${allWarnings.length} item(s))`,
    );
    for (const warn of allWarnings) console.log(`         - ${warn}`);
  }

  const sgResult = await runAstGrepScan(targetRoot, Boolean(options.strict), changedList);
  if (sgResult.status === "pass") {
    console.log("  [PASS] ast-grep YAML rules (.harness/sgconfig.yml)");
  } else if (sgResult.status === "fail") {
    reportSection("ast-grep YAML rules", "", sgResult.issues, failures);
  } else {
    console.log(`  [WARN] ast-grep YAML rules skipped (${sgResult.reason})`);
  }
}

export async function runCheck(
  targetRoot: string,
  version: string,
  options: CheckOptions,
): Promise<number> {
  const level = await detectInstalledLevel(targetRoot);
  const fileSet = getFilesForLevel(level);
  console.log(`Checking dev-harness v${version} (${level}) integrity in ${targetRoot}\n`);
  const failures: string[] = [];

  reportSection(
    "Required files",
    `${fileSet.governance.length} governance + ${fileSet.project.length} project/memory anchors`,
    await checkRequiredFiles(targetRoot, level),
    failures,
  );
  const fm = await checkFrontmatterIntegrity(targetRoot, level);
  reportSection(
    "Frontmatter path integrity",
    `${fm.verified} static references verified across ${fm.audited} files`,
    fm.issues,
    failures,
  );
  const budgets = await checkTokenBudgets(targetRoot);
  reportSection(
    "Token & line budgets",
    `cold-start ~${budgets.coldStartTokens}/${COLD_START_MAX_TOKENS} tokens`,
    budgets.issues,
    failures,
  );
  reportSection(
    ".gitignore policy",
    ".agents/, docs/raw/private/, .env ignored; .harness/ tracked",
    await checkGitignorePolicy(targetRoot),
    failures,
  );
  reportSection(
    "Self-learning inbox (lessons.jsonl)",
    "valid JSONL schema",
    await checkLessonsInbox(targetRoot),
    failures,
  );

  const antiRotIssues = [
    ...(await checkExemplarsIntegrity(targetRoot)),
    ...(await checkSunsetDates(targetRoot)),
    ...(await checkHarnessVersionDrift(targetRoot, version)),
  ];
  reportSection(
    "Anti-context-rot, sunset dates & version drift",
    "EXEMPLARS valid, 0 expired exceptions/flags, pins aligned",
    antiRotIssues,
    failures,
  );

  const freshnessWarnings = await checkMemoryFreshness(targetRoot);
  if (freshnessWarnings.length > 0) {
    console.log(
      `  [WARN] Memory freshness & archive advisories (${freshnessWarnings.length} item(s))`,
    );
    for (const warn of freshnessWarnings) console.log(`         - ${warn}`);
  }

  if (await pathExists(join(targetRoot, "docs/wiki"))) {
    const wiki = await checkWikiIntegrity(targetRoot);
    reportSection(
      "Domain wiki integrity (L3)",
      `${wiki.checkedLinks} link(s) and ${wiki.scannedFiles} file(s) scanned, 0 secrets`,
      wiki.issues,
      failures,
    );
  }

  const hasModules =
    (await pathExists(join(targetRoot, "modules"))) ||
    (await pathExists(join(targetRoot, "internal/modules")));
  if (options.arch || hasModules || options.snapshotDebt) {
    await runArchSection(targetRoot, level, options, failures);
  }

  if (failures.length > 0) {
    console.error(`\nResult: FAIL (${failures.length} issue(s) detected).`);
    return 1;
  }
  console.log("\nResult: PASS (all harness checks green).");
  return 0;
}
