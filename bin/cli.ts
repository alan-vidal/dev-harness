#!/usr/bin/env bun

import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const GOVERNANCE_FILES = [
  "AGENTS.md",
  ".harness/AGENT.md",
  ".harness/contracts/STACK.md",
  ".harness/contracts/ARCHITECTURE.md",
  ".harness/contracts/DESIGN_CURATOR.md",
  ".harness/contracts/PRD_MODULO.md",
  ".harness/prompts/SA1_DESIGN.md",
  ".harness/prompts/SA2_DESIGN.md",
  ".harness/prompts/SA3_DESIGN.md",
  ".harness/prompts/SA_QA.md",
] as const;

const PROJECT_FILES = [
  "DESIGN.md",
  "docs/PRD.md",
] as const;

const OPERATIONAL_DIRS = [
  "docs/specs",
  ".agents/design",
  ".agents/design-reports",
  ".agents/screenshots",
  ".agents/qa-reports",
] as const;

const CHECKED_FRONTMATTER_KEYS = new Set([
  "orchestrator",
  "curator",
  "module_template",
  "parent_contract",
  "immutable_contract",
  "immutable_contracts",
  "orchestrated_curators",
  "related_contracts",
  "subagent_prompts",
]);

const OPTIONAL_RUNTIME_ARTIFACTS = new Set([
  "AGENT_STATE.md",
  "DESIGN_BRIEF.md",
  "STACK_ADJUSTMENT.md",
]);

const PACKAGE_ROOT = resolve(import.meta.dir, "..");
const TEMPLATE_DIR = join(PACKAGE_ROOT, "template");

interface PackageManifest {
  version?: string;
  repository?: { url?: string } | string;
}

interface FrontmatterReference {
  key: string;
  rawPath: string;
}

async function readManifest(): Promise<{ version: string; repoUrl: string }> {
  const pkgFile = Bun.file(join(PACKAGE_ROOT, "package.json"));
  const pkg = (await pkgFile.json()) as PackageManifest;
  const version = pkg.version ?? "0.0.0";
  const rawRepo =
    typeof pkg.repository === "string"
      ? pkg.repository
      : (pkg.repository?.url ?? "https://github.com/alan-vidal/dev-harness.git");
  const repoUrl = rawRepo.replace(/^git\+/, "");
  return { version, repoUrl };
}

function printHelp(version: string): void {
  console.log(`dev-harness v${version} (Bun-exclusive CLI)

Usage:
  bunx github:alan-vidal/dev-harness <command> [options]

Commands:
  install            Install governance engine (.harness/), root AGENTS.md & DESIGN.md, and docs/PRD.md
  update [--local]   Refresh governance engine files while preserving DESIGN.md, docs/*, and .harness/AGENT_STATE.md
  check [dir]        Validate harness file presence, YAML frontmatter path integrity, and .gitignore rules
  --version, -v      Show CLI version
  --help, -h         Show this help message
`);
}

async function pathExists(targetPath: string): Promise<boolean> {
  if (await Bun.file(targetPath).exists()) {
    return true;
  }
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function copyFromTemplate(
  templateRoot: string,
  relativePath: string,
  targetRoot: string,
  overwrite: boolean,
): Promise<"created" | "updated" | "skipped"> {
  const sourcePath = join(templateRoot, relativePath);
  const destPath = join(targetRoot, relativePath);

  const sourceFile = Bun.file(sourcePath);
  if (!(await sourceFile.exists())) {
    throw new Error(`Missing template file: ${sourcePath}`);
  }

  const destFile = Bun.file(destPath);
  const destExists = await destFile.exists();

  if (destExists && !overwrite) {
    return "skipped";
  }

  await mkdir(dirname(destPath), { recursive: true });
  await Bun.write(destPath, sourceFile);
  return destExists ? "updated" : "created";
}

async function ensureOperationalDirs(targetRoot: string): Promise<void> {
  for (const dir of OPERATIONAL_DIRS) {
    await mkdir(join(targetRoot, dir), { recursive: true });
  }
}

async function resolveUpdateTemplateDir(
  repoUrl: string,
  forceLocal: boolean,
): Promise<{ templateDir: string; cleanup: () => Promise<void>; sourceLabel: string }> {
  if (forceLocal) {
    return {
      templateDir: TEMPLATE_DIR,
      cleanup: async () => {},
      sourceLabel: "local bundled template",
    };
  }

  const tempCloneDir = await mkdtemp(join(tmpdir(), "dev-harness-update-"));
  try {
    const proc = Bun.spawn(
      ["git", "clone", "--depth", "1", "--quiet", repoUrl, tempCloneDir],
      { stdout: "ignore", stderr: "pipe" },
    );
    const exitCode = await proc.exited;
    const clonedTemplateDir = join(tempCloneDir, "template");

    if (
      exitCode === 0 &&
      (await Bun.file(join(clonedTemplateDir, "AGENTS.md")).exists())
    ) {
      return {
        templateDir: clonedTemplateDir,
        cleanup: async () => {
          await rm(tempCloneDir, { recursive: true, force: true });
        },
        sourceLabel: `remote latest (${repoUrl})`,
      };
    }
  } catch {
    // Fall back cleanly to the bundled template when offline or git is unavailable.
  }

  await rm(tempCloneDir, { recursive: true, force: true });
  return {
    templateDir: TEMPLATE_DIR,
    cleanup: async () => {},
    sourceLabel: "local bundled template (remote fetch unavailable or pre-release)",
  };
}

async function runInstall(targetRoot: string, version: string): Promise<void> {
  console.log(`Installing dev-harness v${version} into ${targetRoot}\n`);

  const allFiles = [...GOVERNANCE_FILES, ...PROJECT_FILES];
  let createdCount = 0;
  let skippedCount = 0;

  for (const file of allFiles) {
    const status = await copyFromTemplate(TEMPLATE_DIR, file, targetRoot, false);
    if (status === "created") {
      createdCount += 1;
      console.log(`  [+] ${file}`);
    } else {
      skippedCount += 1;
      console.log(`  [=] ${file} (skipped: already exists)`);
    }
  }

  await ensureOperationalDirs(targetRoot);
  for (const dir of OPERATIONAL_DIRS) {
    console.log(`  [d] ${dir}/`);
  }

  console.log(
    `\nDone: ${createdCount} file(s) created, ${skippedCount} skipped.`,
  );
  if (skippedCount > 0) {
    console.log(
      "Tip: Run `update` to refresh governance files while preserving DESIGN.md, docs/*, and .harness/AGENT_STATE.md.",
    );
  }
  console.log(
    "Reminder: Exclude `.agents/` in `.gitignore` and keep `.harness/` tracked in Git (see .harness/contracts/STACK.md Section 6).",
  );
}

async function runUpdate(
  targetRoot: string,
  version: string,
  repoUrl: string,
  forceLocal: boolean,
): Promise<void> {
  const { templateDir, cleanup, sourceLabel } = await resolveUpdateTemplateDir(
    repoUrl,
    forceLocal,
  );

  try {
    console.log(
      `Updating dev-harness v${version} in ${targetRoot}\nSource: ${sourceLabel}\n`,
    );

    let updatedCount = 0;
    let createdCount = 0;
    let preservedCount = 0;

    for (const file of GOVERNANCE_FILES) {
      const status = await copyFromTemplate(templateDir, file, targetRoot, true);
      if (status === "updated") {
        updatedCount += 1;
        console.log(`  [~] ${file} (updated)`);
      } else {
        createdCount += 1;
        console.log(`  [+] ${file} (created)`);
      }
    }

    for (const file of PROJECT_FILES) {
      const status = await copyFromTemplate(templateDir, file, targetRoot, false);
      if (status === "created") {
        createdCount += 1;
        console.log(`  [+] ${file} (restored)`);
      } else {
        preservedCount += 1;
        console.log(`  [=] ${file} (preserved)`);
      }
    }

    await ensureOperationalDirs(targetRoot);

    console.log(
      `\nDone: ${updatedCount} updated, ${createdCount} created/restored, ${preservedCount} project anchor(s) preserved.`,
    );
    console.log(
      "Protected runtime artifacts left untouched: .harness/AGENT_STATE.md, docs/DESIGN_BRIEF.md, docs/STACK_ADJUSTMENT.md, docs/specs/**",
    );
  } finally {
    await cleanup();
  }
}

function stripYamlValue(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  } else {
    const commentIdx = cleaned.indexOf(" #");
    if (commentIdx !== -1) {
      cleaned = cleaned.slice(0, commentIdx).trim();
    }
  }
  return cleaned;
}

function extractFrontmatterReferences(
  markdown: string,
): { hasFrontmatter: boolean; references: FrontmatterReference[] } {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { hasFrontmatter: false, references: [] };
  }

  const endMarkerIdx = normalized.indexOf("\n---", 4);
  if (endMarkerIdx === -1) {
    return { hasFrontmatter: false, references: [] };
  }

  const yamlBlock = normalized.slice(4, endMarkerIdx);
  const lines = yamlBlock.split("\n");
  const references: FrontmatterReference[] = [];
  let activeTopKey: string | null = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) {
      continue;
    }

    const topMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (topMatch) {
      const key = topMatch[1];
      const inlineValue = stripYamlValue(topMatch[2]);

      if (CHECKED_FRONTMATTER_KEYS.has(key)) {
        if (inlineValue.length > 0) {
          references.push({ key, rawPath: inlineValue });
          activeTopKey = null;
        } else {
          activeTopKey = key;
        }
      } else {
        activeTopKey = null;
      }
      continue;
    }

    if (activeTopKey && /^\s+/.test(line)) {
      const listMatch = line.match(/^\s+-\s+(.+)$/);
      if (listMatch) {
        const itemValue = stripYamlValue(listMatch[1]);
        if (itemValue.length > 0) {
          references.push({ key: activeTopKey, rawPath: itemValue });
        }
        continue;
      }

      const mapMatch = line.match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
      if (mapMatch) {
        const subKey = mapMatch[1];
        const mapValue = stripYamlValue(mapMatch[2]);
        if (mapValue.length > 0) {
          references.push({
            key: `${activeTopKey}.${subKey}`,
            rawPath: mapValue,
          });
        }
      }
    }
  }

  return { hasFrontmatter: true, references };
}

function shouldSkipReference(rawPath: string): boolean {
  if (!rawPath || /^(?:none|true|false|null|~)\b/i.test(rawPath)) {
    return true;
  }
  if (rawPath.includes("{{") || rawPath.includes("[")) {
    return true;
  }
  const candidatePath = rawPath.split(/\s+\(/)[0].trim();
  const base = basename(candidatePath);
  if (OPTIONAL_RUNTIME_ARTIFACTS.has(base)) {
    return true;
  }
  return false;
}

function evaluateGitignoreDirectoryStatus(
  gitignoreContent: string,
  dirName: string,
): boolean {
  const escaped = dirName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matchPattern = new RegExp(
    `^/?${escaped}(?:/(?:\\*{1,2})?)?$`,
  );

  let ignored = false;
  for (const rawLine of gitignoreContent.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("!")) {
      const negated = line.slice(1).trim();
      if (matchPattern.test(negated)) {
        ignored = false;
      }
      continue;
    }
    if (matchPattern.test(line)) {
      ignored = true;
    }
  }
  return ignored;
}

async function runCheck(targetRoot: string, version: string): Promise<number> {
  console.log(`Checking dev-harness v${version} integrity in ${targetRoot}\n`);

  const failures: string[] = [];

  // 1. Verify required governance and project anchor files
  const missingFiles: string[] = [];
  for (const relPath of [...GOVERNANCE_FILES, ...PROJECT_FILES]) {
    const absPath = join(targetRoot, relPath);
    if (!(await Bun.file(absPath).exists())) {
      missingFiles.push(relPath);
    }
  }

  if (missingFiles.length === 0) {
    console.log(
      `  [PASS] Required files (${GOVERNANCE_FILES.length} governance + ${PROJECT_FILES.length} project anchors)`,
    );
  } else {
    console.log(
      `  [FAIL] Required files (${missingFiles.length} missing)`,
    );
    for (const missing of missingFiles) {
      const msg = `Missing required file: ${missing}`;
      console.log(`         - ${msg}`);
      failures.push(msg);
    }
  }

  // 2. Discover markdown files and validate YAML frontmatter references
  const filesToAudit = new Set<string>([
    "AGENTS.md",
    "DESIGN.md",
    "docs/PRD.md",
    ".harness/AGENT.md",
  ]);

  const contractsGlob = new Bun.Glob(".harness/contracts/*.md");
  for await (const match of contractsGlob.scan({ cwd: targetRoot })) {
    filesToAudit.add(match.replace(/\\/g, "/"));
  }

  const promptsGlob = new Bun.Glob(".harness/prompts/*.md");
  for await (const match of promptsGlob.scan({ cwd: targetRoot })) {
    filesToAudit.add(match.replace(/\\/g, "/"));
  }

  const brokenRefs: string[] = [];
  let auditedFilesCount = 0;
  let verifiedRefsCount = 0;

  for (const relFile of [...filesToAudit].sort()) {
    const absFile = join(targetRoot, relFile);
    const fileHandle = Bun.file(absFile);
    if (!(await fileHandle.exists())) {
      continue;
    }

    auditedFilesCount += 1;
    const content = await fileHandle.text();
    const { hasFrontmatter, references } = extractFrontmatterReferences(content);

    if (!hasFrontmatter) {
      brokenRefs.push(`${relFile}: missing or malformed YAML frontmatter`);
      continue;
    }

    for (const ref of references) {
      if (shouldSkipReference(ref.rawPath)) {
        continue;
      }

      const cleanPath = ref.rawPath.split(/\s+\(/)[0].trim();
      const resolvedRef = resolve(targetRoot, cleanPath);
      const relToRoot = relative(targetRoot, resolvedRef);

      if (relToRoot.startsWith("..")) {
        brokenRefs.push(
          `${relFile}: ${ref.key} -> ${ref.rawPath} escapes project root`,
        );
        continue;
      }

      verifiedRefsCount += 1;
      if (!(await pathExists(resolvedRef))) {
        brokenRefs.push(
          `${relFile}: ${ref.key} -> ${ref.rawPath} (target does not exist)`,
        );
      }
    }
  }

  if (brokenRefs.length === 0) {
    console.log(
      `  [PASS] Frontmatter path integrity (${verifiedRefsCount} static references verified across ${auditedFilesCount} files)`,
    );
  } else {
    console.log(
      `  [FAIL] Frontmatter path integrity (${brokenRefs.length} issue(s))`,
    );
    for (const issue of brokenRefs) {
      console.log(`         - ${issue}`);
      failures.push(issue);
    }
  }

  // 3. Validate .gitignore rules (.agents/ ignored, .harness/ NOT ignored)
  const gitignoreFile = Bun.file(join(targetRoot, ".gitignore"));
  if (await gitignoreFile.exists()) {
    const gitignoreText = await gitignoreFile.text();
    const agentsIgnored = evaluateGitignoreDirectoryStatus(
      gitignoreText,
      ".agents",
    );
    const harnessIgnored = evaluateGitignoreDirectoryStatus(
      gitignoreText,
      ".harness",
    );

    const gitignoreIssues: string[] = [];
    if (!agentsIgnored) {
      gitignoreIssues.push(
        ".gitignore must exclude `.agents/` (ephemeral artifacts and local skills)",
      );
    }
    if (harnessIgnored) {
      gitignoreIssues.push(
        ".gitignore excludes `.harness/`, which must remain tracked in Git",
      );
    }

    if (gitignoreIssues.length === 0) {
      console.log(
        "  [PASS] .gitignore policy (.agents/ ignored, .harness/ tracked in Git)",
      );
    } else {
      console.log("  [FAIL] .gitignore policy");
      for (const issue of gitignoreIssues) {
        console.log(`         - ${issue}`);
        failures.push(issue);
      }
    }
  } else {
    console.log(
      "  [WARN] .gitignore not found (ensure `.agents/` is ignored and `.harness/` remains tracked once initialized)",
    );
  }

  if (failures.length > 0) {
    console.error(
      `\nResult: FAIL (${failures.length} integrity issue(s) detected).`,
    );
    return 1;
  }

  console.log("\nResult: PASS (all harness checks green).");
  return 0;
}

async function main(): Promise<void> {
  if (typeof Bun === "undefined") {
    console.error("Error: dev-harness requires the Bun runtime.");
    process.exit(1);
  }

  const { version, repoUrl } = await readManifest();
  const args = Bun.argv.slice(2);
  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp(version);
    return;
  }

  if (command === "--version" || command === "-v") {
    console.log(`dev-harness v${version}`);
    return;
  }

  if (command === "install") {
    await runInstall(process.cwd(), version);
    return;
  }

  if (command === "update") {
    const forceLocal = args.includes("--local");
    await runUpdate(process.cwd(), version, repoUrl, forceLocal);
    return;
  }

  if (command === "check") {
    const dirArg = args.find((arg) => arg !== "check" && !arg.startsWith("-"));
    const targetRoot = dirArg ? resolve(process.cwd(), dirArg) : process.cwd();
    const exitCode = await runCheck(targetRoot, version);
    process.exit(exitCode);
  }

  console.error(`Unknown command: ${command}\n`);
  printHelp(version);
  process.exit(1);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message}`);
  process.exit(1);
});
