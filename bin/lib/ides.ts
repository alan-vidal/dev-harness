import { rm } from "node:fs/promises";
import { join } from "node:path";
import { IDE_SHIMS, type IdeTarget, readLockfile, writeLockfile } from "./lifecycle.ts";
import { writeIdeShims } from "./lifecycle-ops.ts";
import { type AskFn, isInteractiveTerminal, parseIdeChoice, promptIdeWizard } from "./wizard.ts";

export interface IdesOptions {
  selection?: string;
  askFn?: AskFn;
}

async function applyIdeChanges(
  targetRoot: string,
  prevIdes: readonly IdeTarget[],
  nextIdes: IdeTarget[],
  prevFiles: Record<string, string>,
): Promise<Record<string, string>> {
  const nextFiles: Record<string, string> = { ...prevFiles };
  const nextSet = new Set<IdeTarget>(nextIdes);

  for (const oldIde of prevIdes) {
    if (nextSet.has(oldIde)) continue;
    const shimPath = IDE_SHIMS[oldIde].path;
    await rm(join(targetRoot, shimPath), { force: true });
    delete nextFiles[shimPath];
    console.log(`  [-] ${shimPath} (removed IDE shim: ${oldIde})`);
  }

  const writtenHashes = await writeIdeShims(targetRoot, nextIdes, { overwrite: true });
  for (const [relPath, hash] of Object.entries(writtenHashes)) {
    nextFiles[relPath] = hash;
  }
  return nextFiles;
}

export async function runIdes(targetRoot: string, options: IdesOptions = {}): Promise<number> {
  const lock = await readLockfile(targetRoot);
  if (!lock) {
    console.error(
      "No .harness/manifest.lock.json found. Run `dev-harness init` (or `install`) first.",
    );
    return 1;
  }

  let nextIdes: IdeTarget[];
  if (options.selection !== undefined) {
    nextIdes = parseIdeChoice(options.selection);
  } else if (options.askFn || isInteractiveTerminal()) {
    nextIdes = await promptIdeWizard(lock.ides, { askFn: options.askFn });
  } else {
    const active = lock.ides.length > 0 ? lock.ides.join(", ") : "none";
    console.log(`Active IDE shims: ${active}`);
    console.log("Usage: dev-harness ides <claude,gemini,copilot,cursor,windsurf|all|none>");
    return 0;
  }

  console.log(`Updating IDE shims in ${targetRoot}\n`);
  const updatedFiles = await applyIdeChanges(targetRoot, lock.ides, nextIdes, lock.files);
  await writeLockfile(targetRoot, { ...lock, ides: nextIdes, files: updatedFiles });

  const summary = nextIdes.length > 0 ? nextIdes.join(", ") : "none (AGENTS.md only)";
  console.log(`\nDone: active IDE shims -> ${summary}.`);
  return 0;
}
