import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { getFilesForLevel, type InstallLevel } from "./manifest.ts";

export type IdeTarget = "claude" | "gemini" | "cursor" | "copilot" | "windsurf";

export interface HarnessLockfile {
  schemaVersion: number;
  harnessVersion: string;
  level: InstallLevel;
  ides: IdeTarget[];
  files: Record<string, string>;
  unsafePaths?: string[];
}

export interface UninstallOptions {
  dryRun?: boolean;
  includeMemory?: boolean;
}

const LOCKFILE_REL_PATH = ".harness/manifest.lock.json";
const ALL_IDES: readonly IdeTarget[] = ["claude", "gemini", "cursor", "copilot", "windsurf"];
const DEFAULT_IDES: readonly IdeTarget[] = ["claude", "gemini", "copilot"];

export const IDE_SHIMS: Readonly<Record<IdeTarget, { path: string; content: string }>> = {
  claude: {
    path: "CLAUDE.md",
    content:
      "# Claude Code Entry Point\n\nFollow `./AGENTS.md` as the single source of truth for triage lanes, contracts, memory, and verification gates.\n",
  },
  gemini: {
    path: "GEMINI.md",
    content:
      "# Gemini CLI Entry Point\n\nFollow `./AGENTS.md` as the single source of truth for triage lanes, contracts, memory, and verification gates.\n",
  },
  copilot: {
    path: ".github/copilot-instructions.md",
    content:
      "# GitHub Copilot Instructions\n\nFollow `./AGENTS.md` as the single source of truth for triage lanes, contracts, memory, and verification gates.\n",
  },
  cursor: {
    path: ".cursor/rules/dev-harness.mdc",
    content:
      "---\ndescription: dev-harness root governance router\nalwaysApply: true\n---\n\nFollow `./AGENTS.md` as the single source of truth for triage lanes, contracts, memory, and verification gates.\n",
  },
  windsurf: {
    path: ".windsurfrules",
    content:
      "# Windsurf Entry Point\n\nFollow `./AGENTS.md` as the single source of truth for triage lanes, contracts, memory, and verification gates.\n",
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isIdeTarget(value: string): value is IdeTarget {
  return ALL_IDES.some((ide) => ide === value);
}

export function parseIdeList(raw: string | undefined): IdeTarget[] {
  if (!raw) return [...DEFAULT_IDES];
  const lower = raw.trim().toLowerCase();
  if (lower === "none") return [];
  if (lower === "all") return [...ALL_IDES];
  const selected: IdeTarget[] = [];
  for (const part of lower
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    if (!isIdeTarget(part)) {
      throw new Error(
        `Unknown IDE target '${part}'. Expected: ${ALL_IDES.join(", ")}, all, or none.`,
      );
    }
    if (!selected.includes(part)) selected.push(part);
  }
  return selected;
}

export function computeSha256(content: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(content).digest("hex");
}

export function isSafeProjectRelPath(targetRoot: string, relPath: string): boolean {
  if (!relPath || relPath.includes("\0")) return false;
  if (isAbsolute(relPath) || relPath.startsWith("/") || relPath.startsWith("\\")) return false;
  if (/^[A-Za-z]:/.test(relPath)) return false;
  const rootAbs = resolve(targetRoot);
  const resolved = resolve(rootAbs, relPath);
  const rel = relative(rootAbs, resolved);
  return rel.length > 0 && rel !== "." && !rel.startsWith("..") && !isAbsolute(rel);
}

export async function readLockfile(targetRoot: string): Promise<HarnessLockfile | null> {
  const file = Bun.file(join(targetRoot, LOCKFILE_REL_PATH));
  if (!(await file.exists())) return null;
  try {
    const raw: unknown = await file.json();
    if (!isRecord(raw) || typeof raw.harnessVersion !== "string" || !isRecord(raw.files)) {
      return null;
    }
    const files: Record<string, string> = {};
    const unsafePaths: string[] = [];
    for (const [k, v] of Object.entries(raw.files)) {
      if (typeof v !== "string") continue;
      if (!isSafeProjectRelPath(targetRoot, k)) {
        unsafePaths.push(k);
        continue;
      }
      files[k] = v;
    }
    const ides = Array.isArray(raw.ides)
      ? raw.ides.filter((item): item is IdeTarget => typeof item === "string" && isIdeTarget(item))
      : [];
    return {
      schemaVersion: typeof raw.schemaVersion === "number" ? raw.schemaVersion : 1,
      harnessVersion: raw.harnessVersion,
      level: raw.level === "l1" ? "l1" : "full",
      ides,
      files,
      ...(unsafePaths.length > 0 ? { unsafePaths } : {}),
    };
  } catch {
    return null;
  }
}

export async function writeLockfile(targetRoot: string, lock: HarnessLockfile): Promise<void> {
  const dest = join(targetRoot, LOCKFILE_REL_PATH);
  await mkdir(dirname(dest), { recursive: true });
  await Bun.write(dest, `${JSON.stringify(lock, null, 2)}\n`);
}

async function isHarnessTemplateRoot(targetRoot: string): Promise<boolean> {
  const file = Bun.file(join(targetRoot, "manifest.json"));
  if (!(await file.exists())) return false;
  try {
    const raw: unknown = await file.json();
    return isRecord(raw) && typeof raw.harnessVersion === "string" && Array.isArray(raw.governance);
  } catch {
    return false;
  }
}

function collectMissingLockEntries(lock: HarnessLockfile, changedFiles?: Set<string>): string[] {
  if (changedFiles) return [];
  const missing: string[] = [];
  for (const rel of getFilesForLevel(lock.level).governance) {
    if (!(rel in lock.files)) {
      missing.push(
        `${LOCKFILE_REL_PATH}: missing required governance entry '${rel}' (run 'dev-harness update')`,
      );
    }
  }
  return missing;
}

export async function verifyGovernanceIntegrity(
  targetRoot: string,
  changedFiles?: Set<string>,
): Promise<string[]> {
  const lockExists = await Bun.file(join(targetRoot, LOCKFILE_REL_PATH)).exists();
  if (!lockExists) {
    if (await isHarnessTemplateRoot(targetRoot)) return [];
    return [
      `${LOCKFILE_REL_PATH}: missing governance lockfile (fail-closed; run 'dev-harness update' to restore)`,
    ];
  }
  const lock = await readLockfile(targetRoot);
  if (!lock) {
    return [
      `${LOCKFILE_REL_PATH}: malformed governance lockfile (possible tampering; run 'dev-harness update')`,
    ];
  }
  const issues: string[] = (lock.unsafePaths ?? []).map(
    (unsafe) =>
      `${LOCKFILE_REL_PATH}: unsafe path '${unsafe}' escapes project root (possible path traversal tampering)`,
  );
  issues.push(...collectMissingLockEntries(lock, changedFiles));
  for (const [relPath, expectedHash] of Object.entries(lock.files).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (changedFiles && !changedFiles.has(relPath)) continue;
    const file = Bun.file(join(targetRoot, relPath));
    if (!(await file.exists())) {
      issues.push(`${relPath}: tracked governance file missing (run 'dev-harness update')`);
      continue;
    }
    const actualHash = computeSha256(await file.bytes());
    if (actualHash !== expectedHash) {
      issues.push(
        `${relPath}: governance integrity SHA-256 mismatch (tampered or local edit; run 'dev-harness update')`,
      );
    }
  }
  return issues;
}

export async function runVersionMigrations(targetRoot: string): Promise<string[]> {
  const notes: string[] = [];
  const legacyHandoff = join(targetRoot, ".harness/memory/CURRENT_HANDOFF.md");
  const localHandoff = join(targetRoot, ".agents/handoff.md");
  if (await Bun.file(legacyHandoff).exists()) {
    if (!(await Bun.file(localHandoff).exists())) {
      await mkdir(dirname(localHandoff), { recursive: true });
      await Bun.write(localHandoff, Bun.file(legacyHandoff));
    }
    await rm(legacyHandoff, { force: true });
    notes.push("migrated .harness/memory/CURRENT_HANDOFF.md -> .agents/handoff.md (gitignored)");
  }
  for (const relDir of [
    ".harness/memory/decisions",
    ".harness/memory/lessons",
    ".harness/memory/escalations",
  ]) {
    await mkdir(join(targetRoot, relDir), { recursive: true });
  }
  return notes;
}

async function removeEmptyDir(dirPath: string): Promise<void> {
  try {
    const entries = await readdir(dirPath);
    if (entries.length === 0) await rm(dirPath, { recursive: true, force: true });
  } catch {
    // Directory already absent.
  }
}

function validateUninstallPaths(targetRoot: string, lock: HarnessLockfile): string[] | null {
  if ((lock.unsafePaths?.length ?? 0) > 0) {
    console.error(
      `Cannot uninstall: lockfile contains unsafe path(s) escaping project root (${lock.unsafePaths?.join(", ")}).`,
    );
    return null;
  }
  const paths = [...Object.keys(lock.files).sort(), LOCKFILE_REL_PATH];
  for (const rel of paths) {
    if (!isSafeProjectRelPath(targetRoot, rel)) {
      console.error(`Cannot uninstall: unsafe path '${rel}' escapes project root.`);
      return null;
    }
  }
  return paths;
}

export async function runUninstall(
  targetRoot: string,
  options: UninstallOptions = {},
): Promise<number> {
  const lock = await readLockfile(targetRoot);
  if (!lock) {
    console.error(
      "Cannot uninstall: missing or invalid .harness/manifest.lock.json (refusing blind deletion).",
    );
    return 1;
  }
  const paths = validateUninstallPaths(targetRoot, lock);
  if (!paths) return 1;
  console.log(
    `${options.dryRun ? "[DRY-RUN] Would remove" : "Uninstalling"} ${paths.length} tracked dev-harness file(s) from ${targetRoot}\n`,
  );
  let removed = 0;
  for (const rel of paths) {
    const abs = join(targetRoot, rel);
    if (!(await Bun.file(abs).exists())) continue;
    if (options.dryRun) {
      console.log(`  [-] ${rel} (would remove)`);
    } else {
      await rm(abs, { force: true });
      console.log(`  [-] ${rel}`);
    }
    removed += 1;
  }
  if (!options.dryRun) {
    if (options.includeMemory) {
      await rm(join(targetRoot, ".harness/memory"), { recursive: true, force: true });
      await rm(join(targetRoot, ".harness/AGENT_STATE.md"), { force: true });
    }
    for (const dir of [
      ".harness/rules",
      ".harness/prompts",
      ".harness/contracts",
      ".harness",
      ".cursor/rules",
      ".cursor",
    ]) {
      await removeEmptyDir(join(targetRoot, dir));
    }
  }
  console.log(`\nDone: ${removed} file(s) ${options.dryRun ? "planned for removal" : "removed"}.`);
  return 0;
}
