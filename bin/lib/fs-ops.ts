import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type DatabaseEngine, readAgentStateMeta } from "./frontmatter.ts";
import { resolveUpdateTemplateDir } from "./git-ref.ts";
import { KICKOFF_REL_PATH, writeKickoffPrompt } from "./kickoff.ts";
import { L1_SLIM_AGENT_MD, L1_SLIM_AGENT_STATE_MD, L1_SLIM_AGENTS_MD } from "./l1-templates.ts";
import {
  type IdeTarget,
  parseIdeList,
  readLockfile,
  runVersionMigrations,
  writeLockfile,
} from "./lifecycle.ts";
import {
  backupIfCustomized,
  buildTrackedHashes,
  cleanupOrphansAndDeprecated,
  copyFromTemplate,
  syncHarnessVersionPins,
  writeIdeShims,
} from "./lifecycle-ops.ts";
import { type InstallLevel, loadTemplateManifest, TEMPLATE_DIR } from "./manifest.ts";

export interface InstallOptions {
  level?: InstallLevel;
  stackLevel?: "L1" | "L2" | "L3";
  databaseEngine?: DatabaseEngine;
  ides?: IdeTarget[];
  codeowner?: string;
}

export interface UpdateOptions {
  forceLocal: boolean;
  ref?: string;
  level?: InstallLevel;
  ides?: IdeTarget[];
  dryRun?: boolean;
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
  for (const pat of ["*.dump", "*.bak", "*.pgdump", "*.sql.gz"]) {
    if (!evaluateGitignoreDirectoryStatus(current, pat)) missing.push(pat);
  }
  if (missing.length === 0) return false;

  const separator = current.endsWith("\n") ? "\n" : "\n\n";
  await Bun.write(
    giPath,
    `${current}${separator}# dev-harness required ignores\n${missing.join("\n")}\n`,
  );
  return true;
}

async function appendL3DependabotEntries(targetRoot: string): Promise<void> {
  const depPath = join(targetRoot, ".github/dependabot.yml");
  if (!(await Bun.file(depPath).exists())) return;
  const depText = await Bun.file(depPath).text();
  if (depText.includes('package-ecosystem: "gomod"')) return;
  const l3Block =
    '  - package-ecosystem: "gomod"\n    directory: "/"\n    schedule:\n      interval: "weekly"\n' +
    '  - package-ecosystem: "npm"\n    directory: "/frontend"\n    schedule:\n      interval: "weekly"\n';
  await Bun.write(depPath, `${depText.trimEnd()}\n${l3Block}`);
}

async function applyInstallStateMeta(
  targetRoot: string,
  level: InstallLevel,
  options: InstallOptions,
): Promise<void> {
  const statePath = join(targetRoot, ".harness/AGENT_STATE.md");
  if (level === "l1") {
    await Bun.write(join(targetRoot, "AGENTS.md"), L1_SLIM_AGENTS_MD);
    await Bun.write(join(targetRoot, ".harness/AGENT.md"), L1_SLIM_AGENT_MD);
    const existingState = await Bun.file(statePath).text();
    if (existingState.includes('stack_level: "[uninitialized | L1 | L2 | L3]"')) {
      const nextState = options.databaseEngine
        ? L1_SLIM_AGENT_STATE_MD.replace(
            'database_engine: "none"',
            `database_engine: "${options.databaseEngine}"`,
          )
        : L1_SLIM_AGENT_STATE_MD;
      await Bun.write(statePath, nextState);
    }
    return;
  }
  if (!(await Bun.file(statePath).exists())) return;
  let updatedState = await Bun.file(statePath).text();
  if (options.stackLevel) {
    updatedState = updatedState.replace(
      'stack_level: "[uninitialized | L1 | L2 | L3]"',
      `stack_level: "${options.stackLevel}"`,
    );
  }
  if (options.databaseEngine) {
    updatedState = updatedState.replace(
      /^database_engine:\s*["']?[a-z]+["']?/m,
      `database_engine: "${options.databaseEngine}"`,
    );
  }
  await Bun.write(statePath, updatedState);
  if (options.stackLevel === "L3") await appendL3DependabotEntries(targetRoot);
}

async function applyCodeownerReplacement(targetRoot: string, codeowner?: string): Promise<void> {
  if (!codeowner) return;
  const coPath = join(targetRoot, ".github/CODEOWNERS");
  if (!(await Bun.file(coPath).exists())) return;
  const updated = (await Bun.file(coPath).text()).replaceAll("@project-maintainers", codeowner);
  await Bun.write(coPath, updated);
  console.log(`  [~] .github/CODEOWNERS (owner set to ${codeowner})`);
}

function printPostInstallHints(codeowner?: string): void {
  const lefthookHint = Bun.which("lefthook")
    ? "lefthook install"
    : "install lefthook then run 'lefthook install'";
  console.log(`  [NEXT] Activate local pre-commit hooks: ${lefthookHint}`);
  if (!codeowner) {
    console.log(
      "  [NEXT] Before prod cutover, replace '@project-maintainers' in .github/CODEOWNERS (or re-run with --codeowner @org/team) and run 'dev-harness scaffold --cutover'.",
    );
  }
}

export async function runInstall(
  targetRoot: string,
  version: string,
  options: InstallOptions = {},
): Promise<void> {
  const level: InstallLevel = options.level ?? "full";
  const ides = options.ides ?? parseIdeList(undefined);
  const set = await loadTemplateManifest(TEMPLATE_DIR, level);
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
  const shimHashes = await writeIdeShims(targetRoot, ides, { overwrite: false });
  await applyInstallStateMeta(targetRoot, level, options);
  const kickoffLevel = level === "l1" ? "L1" : (options.stackLevel ?? "L2");
  const kickoffStatus = await writeKickoffPrompt(targetRoot, kickoffLevel, { force: false });
  if (kickoffStatus === "created") {
    createdCount += 1;
    console.log(`  [+] ${KICKOFF_REL_PATH} (${kickoffLevel} kickoff prompt, editable)`);
  }
  if (await ensureMandatoryGitignoreEntries(targetRoot)) {
    console.log("  [~] .gitignore (appended missing dev-harness ignore entries)");
  }
  await applyCodeownerReplacement(targetRoot, options.codeowner);
  for (const dir of set.dirs) await mkdir(join(targetRoot, dir), { recursive: true });
  await writeLockfile(targetRoot, {
    schemaVersion: 1,
    harnessVersion: version,
    level,
    ides,
    files: await buildTrackedHashes(targetRoot, set.governance, shimHashes),
  });
  console.log(`\nDone: ${createdCount} file(s) created, ${skippedCount} skipped.`);
  console.log(
    `Next step: fill your brief in ${KICKOFF_REL_PATH} and tell your agent to execute it (switch level anytime via 'dev-harness kickoff --level l1|l2|l3 --write --force').`,
  );
  printPostInstallHints(options.codeowner);
}

async function applyUpdateGovernance(params: {
  templateDir: string;
  targetRoot: string;
  version: string;
  governance: readonly string[];
  prevHashes: Record<string, string>;
  dryRun: boolean;
}): Promise<{ updated: number; created: number; backedUp: number }> {
  let updated = 0;
  let created = 0;
  let backedUp = 0;
  const backupTag = new Date().toISOString().replace(/[:.]/g, "-");

  for (const relativePath of params.governance) {
    const wasBackedUp = await backupIfCustomized({
      targetRoot: params.targetRoot,
      relativePath,
      prevHash: params.prevHashes[relativePath],
      backupTag,
      dryRun: params.dryRun,
    });
    if (wasBackedUp) backedUp += 1;
    const status = await copyFromTemplate({
      templateRoot: params.templateDir,
      relativePath,
      targetRoot: params.targetRoot,
      overwrite: true,
      version: params.version,
      dryRun: params.dryRun,
    });
    if (status === "updated") {
      updated += 1;
      console.log(`  [~] ${relativePath} (${params.dryRun ? "would update" : "updated"})`);
    } else {
      created += 1;
      console.log(`  [+] ${relativePath} (${params.dryRun ? "would create" : "created"})`);
    }
  }
  return { updated, created, backedUp };
}

async function finalizeUpdate(params: {
  templateDir: string;
  targetRoot: string;
  version: string;
  level: InstallLevel;
  ides: IdeTarget[];
  dirs: readonly string[];
  governance: readonly string[];
  project: readonly string[];
  shimHashes: Record<string, string>;
  dryRun: boolean;
}): Promise<{ restored: number; preserved: number }> {
  let restored = 0;
  let preserved = 0;
  for (const relativePath of params.project) {
    const status = await copyFromTemplate({
      templateRoot: params.templateDir,
      relativePath,
      targetRoot: params.targetRoot,
      overwrite: false,
      version: params.version,
      dryRun: params.dryRun,
    });
    if (status === "created") restored += 1;
    else preserved += 1;
  }
  if (!params.dryRun) {
    if (params.level === "l1") {
      await Bun.write(join(params.targetRoot, "AGENTS.md"), L1_SLIM_AGENTS_MD);
      await Bun.write(join(params.targetRoot, ".harness/AGENT.md"), L1_SLIM_AGENT_MD);
    }
    for (const dir of params.dirs) await mkdir(join(params.targetRoot, dir), { recursive: true });
    for (const note of await runVersionMigrations(params.targetRoot)) console.log(`  [M] ${note}`);
    await writeLockfile(params.targetRoot, {
      schemaVersion: 1,
      harnessVersion: params.version,
      level: params.level,
      ides: params.ides,
      files: await buildTrackedHashes(params.targetRoot, params.governance, params.shimHashes),
    });
  }
  return { restored, preserved };
}

async function executeUpdatePass(params: {
  templateDir: string;
  targetRoot: string;
  version: string;
  level: InstallLevel;
  ides: IdeTarget[];
  prevHashes: Record<string, string>;
  dryRun: boolean;
}): Promise<void> {
  const { templateDir, targetRoot, version, level, ides, prevHashes, dryRun } = params;
  const set = await loadTemplateManifest(templateDir, level);
  const gov = await applyUpdateGovernance({
    templateDir,
    targetRoot,
    version,
    governance: set.governance,
    prevHashes,
    dryRun,
  });
  const shimHashes = await writeIdeShims(targetRoot, ides, { overwrite: true, dryRun });
  const removed = await cleanupOrphansAndDeprecated({
    targetRoot,
    previousFiles: Object.keys(prevHashes),
    nextTracked: new Set<string>([...set.governance, ...Object.keys(shimHashes)]),
    deprecated: set.deprecated,
    dryRun,
  });
  const synced = await syncHarnessVersionPins(targetRoot, version, dryRun);
  const proj = await finalizeUpdate({
    templateDir,
    targetRoot,
    version,
    level,
    ides,
    dirs: set.dirs,
    governance: set.governance,
    project: set.project,
    shimHashes,
    dryRun,
  });
  console.log(
    `\nDone: ${gov.updated + synced} updated, ${gov.created + proj.restored} created/restored, ${removed} removed, ${proj.preserved} preserved, ${gov.backedUp} backed up.`,
  );
}

export async function runUpdate(
  targetRoot: string,
  version: string,
  repoUrl: string,
  options: UpdateOptions,
): Promise<void> {
  const prevLock = await readLockfile(targetRoot);
  const meta = await readAgentStateMeta(targetRoot);
  const level: InstallLevel = options.level ?? prevLock?.level ?? meta.installLevel;
  const ides = options.ides ?? prevLock?.ides ?? parseIdeList(undefined);
  const dryRun = Boolean(options.dryRun);
  const { templateDir, cleanup, sourceLabel } = await resolveUpdateTemplateDir(repoUrl, options);

  try {
    console.log(
      `${dryRun ? "[DRY-RUN] Previewing update" : "Updating"} dev-harness v${version} (${level}) in ${targetRoot}\nSource: ${sourceLabel}\n`,
    );
    await executeUpdatePass({
      templateDir,
      targetRoot,
      version,
      level,
      ides,
      prevHashes: prevLock?.files ?? {},
      dryRun,
    });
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
