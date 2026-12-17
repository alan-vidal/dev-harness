import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  GOVERNANCE_FILES,
  OPERATIONAL_DIRS,
  PROJECT_FILES,
  TEMPLATE_DIR,
} from "./manifest.ts";

export async function pathExists(targetPath: string): Promise<boolean> {
  if (await Bun.file(targetPath).exists()) {
    return true;
  }
  try {
    await stat(targetPath);
    return true;
  } catch (err: unknown) {
    // ENOENT is expected when checking non-existent paths.
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return false;
    }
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

  const destExists = await Bun.file(destPath).exists();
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

    if (exitCode === 0 && (await Bun.file(join(clonedTemplateDir, "AGENTS.md")).exists())) {
      return {
        templateDir: clonedTemplateDir,
        cleanup: async () => {
          await rm(tempCloneDir, { recursive: true, force: true });
        },
        sourceLabel: `remote latest (${repoUrl})`,
      };
    }
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`  [WARN] Remote template fetch skipped (${reason}); using local bundle.`);
  }

  await rm(tempCloneDir, { recursive: true, force: true });
  return {
    templateDir: TEMPLATE_DIR,
    cleanup: async () => {},
    sourceLabel: "local bundled template (remote fetch unavailable)",
  };
}

export async function runInstall(targetRoot: string, version: string): Promise<void> {
  console.log(`Installing dev-harness v${version} into ${targetRoot}\n`);

  let createdCount = 0;
  let skippedCount = 0;

  for (const file of [...GOVERNANCE_FILES, ...PROJECT_FILES]) {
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

  console.log(`\nDone: ${createdCount} file(s) created, ${skippedCount} skipped.`);
  if (skippedCount > 0) {
    console.log(
      "Tip: Run `update` to refresh governance files while preserving DESIGN.md, docs/*, AGENT_STATE.md, and .harness/memory/*.",
    );
  }
  console.log(
    "Reminder: Exclude `.agents/` in `.gitignore` and keep `.harness/` tracked in Git.",
  );
}

export async function runUpdate(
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
    console.log(`Updating dev-harness v${version} in ${targetRoot}\nSource: ${sourceLabel}\n`);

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
      `\nDone: ${updatedCount} updated, ${createdCount} created/restored, ${preservedCount} project/memory file(s) preserved.`,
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
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("!")) {
      if (matchPattern.test(line.slice(1).trim())) {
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
