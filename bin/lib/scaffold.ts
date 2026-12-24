import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GATE_2B_GO_FILES } from "./scaffold-go.ts";
import { GATE_2B_OPS_FILES } from "./scaffold-ops.ts";
import { GATE_2B_FILES } from "./scaffold-templates.ts";

export interface ScaffoldOptions {
  force?: boolean;
  level?: "ts" | "go";
}

export async function runScaffoldGate2B(
  targetRoot: string,
  options: ScaffoldOptions = {},
): Promise<number> {
  const stack = options.level ?? "ts";
  console.log(`Scaffolding Gate 2B Day-0 Foundations (${stack}) in ${targetRoot}\n`);
  let created = 0;
  let skipped = 0;
  const allFiles: Record<string, string> =
    stack === "go" ? { ...GATE_2B_GO_FILES } : { ...GATE_2B_FILES, ...GATE_2B_OPS_FILES };

  for (const [relPath, content] of Object.entries(allFiles)) {
    const dest = join(targetRoot, relPath);
    const exists = await Bun.file(dest).exists();
    if (exists && !options.force) {
      skipped += 1;
      console.log(`  [=] ${relPath} (skipped: already exists)`);
      continue;
    }
    await mkdir(dirname(dest), { recursive: true });
    await Bun.write(dest, content);
    created += 1;
    console.log(`  [${exists ? "~" : "+"}] ${relPath}`);
  }

  console.log(`\nDone: ${created} file(s) created/updated, ${skipped} skipped.`);
  return 0;
}
