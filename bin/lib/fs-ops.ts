import { mkdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readAgentStateMeta } from "./frontmatter.ts";
import { resolveUpdateTemplateDir } from "./git-ref.ts";
import {
  DEPRECATED_GOVERNANCE_FILES,
  getFilesForLevel,
  type InstallLevel,
  TEMPLATE_DIR,
} from "./manifest.ts";

const VERSION_STAMPED_FILES = new Set(["lefthook.yml", ".github/workflows/ci.yml"]);

export interface InstallOptions {
  level?: InstallLevel;
}

export interface UpdateOptions {
  forceLocal: boolean;
  ref?: string;
  level?: InstallLevel;
}

interface CopyTemplateRequest {
  templateRoot: string;
  relativePath: string;
  targetRoot: string;
  overwrite: boolean;
  version: string;
}

function isEnoentError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return "code" in error && error.code === "ENOENT";
}

export async function pathExists(targetPath: string): Promise<boolean> {
  if (await Bun.file(targetPath).exists()) return true;
  try {
    await stat(targetPath);
    return true;
  } catch (error: unknown) {
    if (isEnoentError(error)) return false;
    throw error;
  }
}

async function detectInstalledLevel(targetRoot: string): Promise<InstallLevel> {
  const meta = await readAgentStateMeta(targetRoot);
  return meta.installLevel;
}

async function copyFromTemplate(
  req: CopyTemplateRequest,
): Promise<"created" | "updated" | "skipped"> {
  const sourcePath = join(req.templateRoot, req.relativePath);
  const destPath = join(req.targetRoot, req.relativePath);
  const sourceFile = Bun.file(sourcePath);

  if (!(await sourceFile.exists())) {
    throw new Error(`Missing template file: ${sourcePath}`);
  }
  const destExists = await Bun.file(destPath).exists();
  if (destExists && !req.overwrite) return "skipped";

  await mkdir(dirname(destPath), { recursive: true });
  if (VERSION_STAMPED_FILES.has(req.relativePath)) {
    const rendered = (await sourceFile.text()).replaceAll("{{HARNESS_VERSION}}", req.version);
    await Bun.write(destPath, rendered);
  } else {
    await Bun.write(destPath, sourceFile);
  }
  return destExists ? "updated" : "created";
}

export async function ensureMandatoryGitignoreEntries(targetRoot: string): Promise<boolean> {
  const giPath = join(targetRoot, ".gitignore");
  const giFile = Bun.file(giPath);
  if (!(await giFile.exists())) return false;
  const current = await giFile.text();
  const missing: string[] = [];
  if (!evaluateGitignoreDirectoryStatus(current, ".agents")) missing.push(".agents/");
  if (!evaluateGitignoreDirectoryStatus(current, "docs/raw/private")) {
    missing.push("docs/raw/private/");
  }
  if (!evaluateGitignoreDirectoryStatus(current, ".env")) missing.push(".env");
  if (missing.length === 0) return false;

  const separator = current.endsWith("\n") ? "\n" : "\n\n";
  await Bun.write(
    giPath,
    `${current}${separator}# dev-harness required ignores\n${missing.join("\n")}\n`,
  );
  return true;
}

async function ensureOperationalDirs(targetRoot: string, dirs: readonly string[]): Promise<void> {
  for (const dir of dirs) {
    await mkdir(join(targetRoot, dir), { recursive: true });
  }
}

async function syncHarnessVersionPins(targetRoot: string, version: string): Promise<number> {
  let updated = 0;
  const expectedTag = `dev-harness#v${version}`;
  for (const relPath of VERSION_STAMPED_FILES) {
    const absPath = join(targetRoot, relPath);
    const file = Bun.file(absPath);
    if (!(await file.exists())) continue;
    const text = await file.text();
    const next = text.replace(/dev-harness#v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g, expectedTag);
    if (next !== text) {
      await Bun.write(absPath, next);
      updated += 1;
      console.log(`  [~] ${relPath} (synced pin -> ${expectedTag})`);
    }
  }
  return updated;
}

async function removeDeprecatedGovernanceFiles(targetRoot: string): Promise<number> {
  let removed = 0;
  for (const relPath of DEPRECATED_GOVERNANCE_FILES) {
    const absPath = join(targetRoot, relPath);
    if (await Bun.file(absPath).exists()) {
      await rm(absPath, { force: true });
      removed += 1;
      console.log(`  [-] ${relPath} (removed deprecated)`);
    }
  }
  return removed;
}

export async function runInstall(
  targetRoot: string,
  version: string,
  options: InstallOptions = {},
): Promise<void> {
  const level: InstallLevel = options.level ?? "full";
  const set = getFilesForLevel(level);
  console.log(`Installing dev-harness v${version} (${level}) into ${targetRoot}\n`);

  let createdCount = 0;
  let skippedCount = 0;
  for (const relativePath of [...set.governance, ...set.project]) {
    const status = await copyFromTemplate({
      templateRoot: TEMPLATE_DIR,
      relativePath,
      targetRoot,
      overwrite: false,
      version,
    });
    if (status === "created") {
      createdCount += 1;
      console.log(`  [+] ${relativePath}`);
    } else {
      skippedCount += 1;
      console.log(`  [=] ${relativePath} (skipped: already exists)`);
    }
  }

  if (level === "l1") {
    const statePath = join(targetRoot, ".harness/AGENT_STATE.md");
    const stateText = (await Bun.file(statePath).text()).replace(
      'stack_level: "[uninitialized | L1 | L2 | L3]"',
      'stack_level: "L1"',
    );
    await Bun.write(statePath, stateText);
  }

  if (await ensureMandatoryGitignoreEntries(targetRoot)) {
    console.log("  [~] .gitignore (appended missing dev-harness ignore entries)");
  }
  await ensureOperationalDirs(targetRoot, set.dirs);
  console.log(`\nDone: ${createdCount} file(s) created, ${skippedCount} skipped.`);
}

async function applyUpdateFiles(params: {
  templateDir: string;
  targetRoot: string;
  version: string;
  governance: readonly string[];
  project: readonly string[];
}): Promise<{ updated: number; created: number; preserved: number }> {
  let updated = 0;
  let created = 0;
  let preserved = 0;

  for (const relativePath of params.governance) {
    const status = await copyFromTemplate({
      templateRoot: params.templateDir,
      relativePath,
      targetRoot: params.targetRoot,
      overwrite: true,
      version: params.version,
    });
    if (status === "updated") {
      updated += 1;
      console.log(`  [~] ${relativePath} (updated)`);
    } else {
      created += 1;
      console.log(`  [+] ${relativePath} (created)`);
    }
  }

  for (const relativePath of params.project) {
    const status = await copyFromTemplate({
      templateRoot: params.templateDir,
      relativePath,
      targetRoot: params.targetRoot,
      overwrite: false,
      version: params.version,
    });
    if (status === "created") {
      created += 1;
      console.log(`  [+] ${relativePath} (restored)`);
    } else {
      preserved += 1;
      console.log(`  [=] ${relativePath} (preserved)`);
    }
  }

  return { updated, created, preserved };
}

export async function runUpdate(
  targetRoot: string,
  version: string,
  repoUrl: string,
  options: UpdateOptions,
): Promise<void> {
  const level: InstallLevel = options.level ?? (await detectInstalledLevel(targetRoot));
  const set = getFilesForLevel(level);
  const { templateDir, cleanup, sourceLabel } = await resolveUpdateTemplateDir(repoUrl, options);

  try {
    console.log(
      `Updating dev-harness v${version} (${level}) in ${targetRoot}\nSource: ${sourceLabel}\n`,
    );
    const counts = await applyUpdateFiles({
      templateDir,
      targetRoot,
      version,
      governance: set.governance,
      project: set.project,
    });
    const removedCount = await removeDeprecatedGovernanceFiles(targetRoot);
    const syncedPins = await syncHarnessVersionPins(targetRoot, version);
    await ensureOperationalDirs(targetRoot, set.dirs);
    console.log(
      `\nDone: ${counts.updated + syncedPins} updated, ${counts.created} created/restored, ${removedCount} removed, ${counts.preserved} preserved.`,
    );
  } finally {
    await cleanup();
  }
}

export function evaluateGitignoreDirectoryStatus(
  gitignoreContent: string,
  dirName: string,
): boolean {
  const escaped = dirName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matchPattern = new RegExp(`^/?${escaped}(?:/(?:\\*{1,2})?)?$`);
  let ignored = false;

  for (const rawLine of gitignoreContent.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("!")) {
      if (matchPattern.test(line.slice(1).trim())) ignored = false;
      continue;
    }
    if (matchPattern.test(line)) ignored = true;
  }
  return ignored;
}
