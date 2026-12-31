import { checkAsciiComments, checkPinnedWorkflowActions } from "../bin/lib/check-hygiene.ts";
import { listSortedGlob } from "../bin/lib/scan-sql-secrets.ts";

async function checkCliFileLocCeiling(root: string): Promise<string[]> {
  const files = ["bin/cli.ts", ...(await listSortedGlob("bin/lib/*.ts", root))].sort();
  const issues: string[] = [];
  for (const rel of files) {
    const loc = (await Bun.file(rel).text()).replace(/\r\n/g, "\n").split("\n").length;
    if (loc > 500) issues.push(`${rel}: ${loc} LOC (max 500)`);
  }
  return issues;
}

async function main(): Promise<void> {
  const root = process.cwd();
  const issues: string[] = [
    ...(await checkCliFileLocCeiling(root)),
    ...(await checkPinnedWorkflowActions(root)),
    ...(await checkAsciiComments(root, undefined, ["bin/**/*.ts", "scripts/**/*.ts"])),
  ];

  if (issues.length > 0) {
    console.error(`Root governance check FAIL (${issues.length} issue(s)):`);
    for (const issue of issues) console.error(`  - ${issue}`);
    process.exit(1);
  }
  console.log("Root governance check PASS (LOC <= 500, SHA-40 Actions, ASCII-only comments).");
}

main().catch((error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
