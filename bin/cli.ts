#!/usr/bin/env bun

import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const GOVERNANCE_FILES = [
  "AGENT.md",
  "STACK.md",
  "ARCHITECTURE.md",
  "DESIGN_CURATOR.md",
  "PRD_MODULO.md",
  ".agents/prompts/SA1_DESIGN.md",
  ".agents/prompts/SA2_DESIGN.md",
  ".agents/prompts/SA3_DESIGN.md",
  ".agents/prompts/SA_QA.md",
] as const;

const PROJECT_FILES = [
  "PRD.md",
  "DESIGN.md",
] as const;

const OPERATIONAL_DIRS = [
  "docs/specs",
  ".agents/design",
  ".agents/design-reports",
  ".agents/screenshots",
  ".agents/qa-reports",
] as const;

const PACKAGE_ROOT = resolve(import.meta.dir, "..");
const TEMPLATE_DIR = join(PACKAGE_ROOT, "template");

async function readVersion(): Promise<string> {
  const pkgFile = Bun.file(join(PACKAGE_ROOT, "package.json"));
  const pkg = (await pkgFile.json()) as { version?: string };
  return pkg.version ?? "0.0.0";
}

function printHelp(version: string): void {
  console.log(`dev-harness v${version} (Bun-exclusive CLI)

Usage:
  bunx github:alan-vidal/dev-harness <command>

Commands:
  install    Install dev-harness contracts, prompts, and directories in the current project
  update     Update governance contracts and prompts while preserving project files
  --version  Show CLI version
  --help     Show this help message
`);
}

async function copyTemplateFile(
  relativePath: string,
  targetRoot: string,
  overwrite: boolean,
): Promise<"created" | "updated" | "skipped" | "preserved"> {
  const sourcePath = join(TEMPLATE_DIR, relativePath);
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

async function runInstall(targetRoot: string, version: string): Promise<void> {
  console.log(`Installing dev-harness v${version} into ${targetRoot}\n`);

  const allFiles = [...GOVERNANCE_FILES, ...PROJECT_FILES];
  let createdCount = 0;
  let skippedCount = 0;

  for (const file of allFiles) {
    const status = await copyTemplateFile(file, targetRoot, false);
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
      "Tip: Run `update` to refresh governance files while preserving project definitions.",
    );
  }
  console.log(
    "Reminder: Exclude `.agents/` runtime outputs in your project's `.gitignore` (see STACK.md Section 6).",
  );
}

async function runUpdate(targetRoot: string, version: string): Promise<void> {
  console.log(`Updating dev-harness v${version} in ${targetRoot}\n`);

  let updatedCount = 0;
  let createdCount = 0;
  let preservedCount = 0;

  for (const file of GOVERNANCE_FILES) {
    const status = await copyTemplateFile(file, targetRoot, true);
    if (status === "updated") {
      updatedCount += 1;
      console.log(`  [~] ${file} (updated)`);
    } else {
      createdCount += 1;
      console.log(`  [+] ${file} (created)`);
    }
  }

  for (const file of PROJECT_FILES) {
    const status = await copyTemplateFile(file, targetRoot, false);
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
    `\nDone: ${updatedCount} updated, ${createdCount} created/restored, ${preservedCount} project file(s) preserved.`,
  );
}

async function main(): Promise<void> {
  if (typeof Bun === "undefined") {
    console.error("Error: dev-harness requires the Bun runtime.");
    process.exit(1);
  }

  const version = await readVersion();
  const command = Bun.argv[2];

  if (!command || command === "--help" || command === "-h") {
    printHelp(version);
    return;
  }

  if (command === "--version" || command === "-v") {
    console.log(`dev-harness v${version}`);
    return;
  }

  const targetRoot = process.cwd();

  if (command === "install") {
    await runInstall(targetRoot, version);
    return;
  }

  if (command === "update") {
    await runUpdate(targetRoot, version);
    return;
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
