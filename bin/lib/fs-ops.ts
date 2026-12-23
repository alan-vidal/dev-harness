import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  DEPRECATED_GOVERNANCE_FILES,
  getFilesForLevel,
  type InstallLevel,
  TEMPLATE_DIR,
} from "./manifest.ts";

const SEMVER_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const VERSION_STAMPED_FILES = new Set(["lefthook.yml", ".github/workflows/ci.yml"]);

export interface InstallOptions {
  level?: InstallLevel;
}

export interface UpdateOptions {
  forceLocal: boolean;
  ref?: string;
  level?: InstallLevel;
}

export async function pathExists(targetPath: string): Promise<boolean> {
  if (await Bun.file(targetPath).exists()) return true;
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function detectInstalledLevel(targetRoot: string): Promise<InstallLevel> {
  const stateFile = Bun.file(join(targetRoot, ".harness/AGENT_STATE.md"));
  if (!(await stateFile.exists())) return "full";
  const text = await stateFile.text();
  const match = text.match(/^stack_level:\s*["']?(L1|L2|L3|uninitialized)["']?/m);
  return match?.[1] === "L1" ? "l1" : "full";
}

export function isValidPinnedRef(ref: string): boolean {
  return SEMVER_TAG_RE.test(ref) || COMMIT_SHA_RE.test(ref);
}

export function pickHighestSemverTag(tags: string[]): string | null {
  const parsed = tags
    .map((tag) => {
      const m = tag.match(SEMVER_TAG_RE);
      if (!m?.[1] || !m[2] || !m[3]) return null;
      return {
        tag,
        major: Number(m[1]),
        minor: Number(m[2]),
        patch: Number(m[3]),
        isPre: tag.includes("-"),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  if (parsed.length === 0) return null;

  parsed.sort((a, b) => {
    if (a.major !== b.major) return b.major - a.major;
    if (a.minor !== b.minor) return b.minor - a.minor;
    if (a.patch !== b.patch) return b.patch - a.patch;
    if (a.isPre !== b.isPre) return a.isPre ? 1 : -1;
    return b.tag.localeCompare(a.tag);
  });
  return parsed[0]?.tag ?? null;
}

async function resolveLatestRemoteTag(repoUrl: string): Promise<string | null> {
  const proc = Bun.spawn(["git", "ls-remote", "--tags", "--refs", repoUrl, "v*"], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (exitCode !== 0) return null;
  const tags: string[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.match(/refs\/tags\/(v[^\s]+)$/);
    if (match?.[1]) tags.push(match[1]);
  }
  return pickHighestSemverTag(tags);
}

async function copyFromTemplate(
  templateRoot: string,
  relativePath: string,
  targetRoot: string,
  overwrite: boolean,
  version: string,
): Promise<"created" | "updated" | "skipped"> {
  const sourcePath = join(templateRoot, relativePath);
  const destPath = join(targetRoot, relativePath);
  const sourceFile = Bun.file(sourcePath);

  if (!(await sourceFile.exists())) {
    throw new Error(`Missing template file: ${sourcePath}`);
  }
  const destExists = await Bun.file(destPath).exists();
  if (destExists && !overwrite) return "skipped";

  await mkdir(dirname(destPath), { recursive: true });
  if (VERSION_STAMPED_FILES.has(relativePath)) {
    const rendered = (await sourceFile.text()).replaceAll("{{HARNESS_VERSION}}", version);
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

async function clonePinnedRef(repoUrl: string, ref: string, destDir: string): Promise<boolean> {
  if (COMMIT_SHA_RE.test(ref)) {
    const init = Bun.spawn(["git", "init", "--quiet", destDir], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await init.exited) !== 0) return false;
    const fetch = Bun.spawn(["git", "-C", destDir, "fetch", "--depth", "1", repoUrl, ref], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await fetch.exited) !== 0) return false;
    const checkout = Bun.spawn(["git", "-C", destDir, "checkout", "--quiet", "FETCH_HEAD"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    return (await checkout.exited) === 0;
  }
  const proc = Bun.spawn(
    ["git", "clone", "--depth", "1", "--branch", ref, "--quiet", repoUrl, destDir],
    { stdout: "ignore", stderr: "ignore" },
  );
  return (await proc.exited) === 0;
}

async function resolveUpdateTemplateDir(
  repoUrl: string,
  options: UpdateOptions,
): Promise<{ templateDir: string; cleanup: () => Promise<void>; sourceLabel: string }> {
  if (options.forceLocal) {
    return {
      templateDir: TEMPLATE_DIR,
      cleanup: async () => {},
      sourceLabel: "local bundled template",
    };
  }
  if (options.ref && !isValidPinnedRef(options.ref)) {
    throw new Error(
      `Ref '${options.ref}' rejected: update requires an immutable SemVer tag (vX.Y.Z) or 40-char commit SHA (never a floating branch).`,
    );
  }
  const targetRef = options.ref ?? (await resolveLatestRemoteTag(repoUrl));
  if (!targetRef) {
    return {
      templateDir: TEMPLATE_DIR,
      cleanup: async () => {},
      sourceLabel: "local bundled template (no remote SemVer tag available)",
    };
  }
  const tempCloneDir = await mkdtemp(join(tmpdir(), "dev-harness-update-"));
  const ok = await clonePinnedRef(repoUrl, targetRef, tempCloneDir);
  const clonedTemplateDir = join(tempCloneDir, "template");
  if (ok && (await Bun.file(join(clonedTemplateDir, "AGENTS.md")).exists())) {
    return {
      templateDir: clonedTemplateDir,
      cleanup: async () => {
        await rm(tempCloneDir, { recursive: true, force: true });
      },
      sourceLabel: `remote pinned ref ${targetRef} (${repoUrl})`,
    };
  }
  await rm(tempCloneDir, { recursive: true, force: true });
  return {
    templateDir: TEMPLATE_DIR,
    cleanup: async () => {},
    sourceLabel: "local bundled template (remote fetch unavailable)",
  };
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
  for (const file of [...set.governance, ...set.project]) {
    const status = await copyFromTemplate(TEMPLATE_DIR, file, targetRoot, false, version);
    if (status === "created") {
      createdCount += 1;
      console.log(`  [+] ${file}`);
    } else {
      skippedCount += 1;
      console.log(`  [=] ${file} (skipped: already exists)`);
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
    let updatedCount = 0;
    let createdCount = 0;
    let preservedCount = 0;

    for (const file of set.governance) {
      const status = await copyFromTemplate(templateDir, file, targetRoot, true, version);
      if (status === "updated") {
        updatedCount += 1;
        console.log(`  [~] ${file} (updated)`);
      } else {
        createdCount += 1;
        console.log(`  [+] ${file} (created)`);
      }
    }
    const removedCount = await removeDeprecatedGovernanceFiles(targetRoot);
    const syncedPins = await syncHarnessVersionPins(targetRoot, version);

    for (const file of set.project) {
      const status = await copyFromTemplate(templateDir, file, targetRoot, false, version);
      if (status === "created") {
        createdCount += 1;
        console.log(`  [+] ${file} (restored)`);
      } else {
        preservedCount += 1;
        console.log(`  [=] ${file} (preserved)`);
      }
    }

    await ensureOperationalDirs(targetRoot, set.dirs);
    console.log(
      `\nDone: ${updatedCount + syncedPins} updated, ${createdCount} created/restored, ${removedCount} removed, ${preservedCount} preserved.`,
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
