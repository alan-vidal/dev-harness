import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { computeSha256, IDE_SHIMS, type IdeTarget, isSafeProjectRelPath } from "./lifecycle.ts";

const VERSION_STAMPED_FILES = new Set(["lefthook.yml", ".github/workflows/ci.yml"]);

export interface CopyRequest {
  templateRoot: string;
  relativePath: string;
  targetRoot: string;
  overwrite: boolean;
  version: string;
  dryRun?: boolean;
}

export async function copyFromTemplate(
  req: CopyRequest,
): Promise<"created" | "updated" | "skipped"> {
  const sourcePath = join(req.templateRoot, req.relativePath);
  const destPath = join(req.targetRoot, req.relativePath);
  const sourceFile = Bun.file(sourcePath);

  if (!(await sourceFile.exists())) throw new Error(`Missing template file: ${sourcePath}`);
  const destExists = await Bun.file(destPath).exists();
  if (destExists && !req.overwrite) return "skipped";
  if (req.dryRun) return destExists ? "updated" : "created";

  await mkdir(dirname(destPath), { recursive: true });
  if (VERSION_STAMPED_FILES.has(req.relativePath)) {
    const rendered = (await sourceFile.text()).replaceAll("{{HARNESS_VERSION}}", req.version);
    await Bun.write(destPath, rendered);
  } else {
    await Bun.write(destPath, sourceFile);
  }
  return destExists ? "updated" : "created";
}

export async function backupIfCustomized(params: {
  targetRoot: string;
  relativePath: string;
  prevHash?: string;
  backupTag: string;
  dryRun: boolean;
}): Promise<boolean> {
  if (!params.prevHash) return false;
  const dest = join(params.targetRoot, params.relativePath);
  if (!(await Bun.file(dest).exists())) return false;
  const currentHash = computeSha256(await Bun.file(dest).bytes());
  if (currentHash === params.prevHash) return false;

  if (!params.dryRun) {
    const backupPath = join(
      params.targetRoot,
      ".agents/harness-backups",
      params.backupTag,
      params.relativePath,
    );
    await mkdir(dirname(backupPath), { recursive: true });
    await Bun.write(backupPath, Bun.file(dest));
  }
  console.log(
    `  [!] ${params.relativePath} (local customization detected${params.dryRun ? "" : ` -> backed up to .agents/harness-backups/${params.backupTag}/`})`,
  );
  return true;
}

export async function writeIdeShims(
  targetRoot: string,
  ides: readonly IdeTarget[],
  options: { overwrite: boolean; dryRun?: boolean },
): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const ide of ides) {
    const shim = IDE_SHIMS[ide];
    const dest = join(targetRoot, shim.path);
    const exists = await Bun.file(dest).exists();
    if (!exists || options.overwrite) {
      if (!options.dryRun) {
        await mkdir(dirname(dest), { recursive: true });
        await Bun.write(dest, shim.content);
      }
      console.log(`  [${exists ? "~" : "+"}] ${shim.path} (IDE shim: ${ide})`);
    }
    hashes[shim.path] = computeSha256(shim.content);
  }
  return hashes;
}

export async function buildTrackedHashes(
  targetRoot: string,
  governanceFiles: readonly string[],
  shimHashes: Record<string, string>,
): Promise<Record<string, string>> {
  const files: Record<string, string> = { ...shimHashes };
  for (const relPath of governanceFiles) {
    const file = Bun.file(join(targetRoot, relPath));
    if (await file.exists()) files[relPath] = computeSha256(await file.bytes());
  }
  return files;
}

const PIN_SYNC_FILES = ["package.json", "lefthook.yml", ".github/workflows/ci.yml"] as const;
const FLOATING_HARNESS_PIN_RE =
  /github:alan-vidal\/dev-harness(?![#@](?:v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|v\{\{HARNESS_VERSION\}\}|[0-9a-f]{40}))/g;

export async function syncHarnessVersionPins(
  targetRoot: string,
  version: string,
  dryRun: boolean,
): Promise<number> {
  let updated = 0;
  const expectedTag = `dev-harness#v${version}`;
  for (const relPath of PIN_SYNC_FILES) {
    const absPath = join(targetRoot, relPath);
    const file = Bun.file(absPath);
    if (!(await file.exists())) continue;
    const text = await file.text();
    const next = text
      .replace(/dev-harness#v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g, expectedTag)
      .replace(FLOATING_HARNESS_PIN_RE, `github:alan-vidal/${expectedTag}`);
    if (next !== text) {
      if (!dryRun) await Bun.write(absPath, next);
      updated += 1;
      console.log(`  [~] ${relPath} (${dryRun ? "would sync" : "synced"} pin -> ${expectedTag})`);
    }
  }
  return updated;
}

export async function cleanupOrphansAndDeprecated(params: {
  targetRoot: string;
  previousFiles: readonly string[];
  nextTracked: Set<string>;
  deprecated: readonly string[];
  dryRun: boolean;
}): Promise<number> {
  const toRemove = new Set<string>(params.deprecated);
  for (const prev of params.previousFiles) {
    if (!params.nextTracked.has(prev)) toRemove.add(prev);
  }
  let removed = 0;
  for (const relPath of [...toRemove].sort()) {
    if (!isSafeProjectRelPath(params.targetRoot, relPath)) {
      throw new Error(
        `Refusing to delete unsafe path '${relPath}' outside project root during cleanup.`,
      );
    }
    const absPath = join(params.targetRoot, relPath);
    if (!(await Bun.file(absPath).exists())) continue;
    if (!params.dryRun) await rm(absPath, { force: true });
    removed += 1;
    console.log(
      `  [-] ${relPath} (${params.dryRun ? "would remove orphan/deprecated" : "removed"})`,
    );
  }
  return removed;
}
