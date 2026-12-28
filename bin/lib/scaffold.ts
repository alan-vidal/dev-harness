import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GATE_2B_GO_FILES } from "./scaffold-go.ts";
import { GATE_2B_OPS_FILES } from "./scaffold-ops.ts";
import { GATE_2B_FILES } from "./scaffold-templates.ts";

export interface ScaffoldOptions {
  force?: boolean;
  level?: "ts" | "go" | "l1";
  visualAuditOnly?: boolean;
}

export async function runScaffoldGate2B(
  targetRoot: string,
  options: ScaffoldOptions = {},
): Promise<number> {
  const stack = options.level ?? "ts";
  const label = options.visualAuditOnly ? "visual-audit" : stack;
  console.log(`Scaffolding Day-0 Foundations (${label}) in ${targetRoot}\n`);
  let created = 0;
  let skipped = 0;
  let allFiles: Record<string, string>;
  if (options.visualAuditOnly || stack === "l1") {
    const visualScript = GATE_2B_OPS_FILES["scripts/visual-audit.ts"];
    allFiles = visualScript ? { "scripts/visual-audit.ts": visualScript } : {};
  } else if (stack === "go") {
    allFiles = { ...GATE_2B_GO_FILES };
  } else {
    allFiles = { ...GATE_2B_FILES, ...GATE_2B_OPS_FILES };
  }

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
