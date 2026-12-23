import { join } from "node:path";
import { SCOPED_RULE_MAX_LINES } from "./manifest.ts";

export interface LearnOptions {
  prune?: boolean;
}

interface LessonRecord {
  id: string;
  layer: string;
  trigger: string;
  anti_pattern: string;
  pattern: string;
  count: number;
  status: string;
  promotion_target: string;
}

function hasStringField(obj: object, key: string): boolean {
  return key in obj && typeof Reflect.get(obj, key) === "string";
}

function isLessonRecord(value: unknown): value is LessonRecord {
  if (typeof value !== "object" || value === null) return false;
  return (
    hasStringField(value, "id") &&
    hasStringField(value, "layer") &&
    hasStringField(value, "trigger") &&
    hasStringField(value, "anti_pattern") &&
    hasStringField(value, "pattern") &&
    "count" in value &&
    typeof Reflect.get(value, "count") === "number" &&
    hasStringField(value, "status") &&
    hasStringField(value, "promotion_target")
  );
}

function parseLessons(content: string): {
  active: LessonRecord[];
  promotedLines: string[];
  keptLines: string[];
  parseErrors: number;
} {
  const active: LessonRecord[] = [];
  const promotedLines: string[] = [];
  const keptLines: string[] = [];
  let parseErrors = 0;

  for (const rawLine of content.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isLessonRecord(parsed)) {
        parseErrors += 1;
        keptLines.push(line);
        continue;
      }
      if (parsed.status === "promoted") {
        promotedLines.push(line);
      } else {
        keptLines.push(line);
        if (parsed.status !== "template") active.push(parsed);
      }
    } catch {
      parseErrors += 1;
      keptLines.push(line);
    }
  }
  return { active, promotedLines, keptLines, parseErrors };
}

async function prunePromotedLessons(
  targetRoot: string,
  keptLines: string[],
  promotedLines: string[],
): Promise<void> {
  if (promotedLines.length === 0) {
    console.log("  No promoted lessons to archive.");
    return;
  }
  const inboxPath = join(targetRoot, ".harness/memory/lessons.jsonl");
  const archivePath = join(targetRoot, ".harness/memory/lessons.archive.jsonl");
  const existingArchive = (await Bun.file(archivePath).exists())
    ? await Bun.file(archivePath).text()
    : "";
  const prefix =
    existingArchive && !existingArchive.endsWith("\n") ? `${existingArchive}\n` : existingArchive;
  await Bun.write(archivePath, `${prefix}${promotedLines.join("\n")}\n`);
  await Bun.write(inboxPath, keptLines.length > 0 ? `${keptLines.join("\n")}\n` : "");
  console.log(
    `  [PRUNED] Archived ${promotedLines.length} promoted lesson(s) to .harness/memory/lessons.archive.jsonl.`,
  );
}

async function reportOversizedScopedRules(targetRoot: string): Promise<void> {
  const oversized: string[] = [];
  for await (const match of new Bun.Glob(".harness/memory/rules/*.md").scan({ cwd: targetRoot })) {
    const rel = match.replace(/\\/g, "/");
    const lines = (await Bun.file(join(targetRoot, rel)).text())
      .replace(/\r\n/g, "\n")
      .split("\n").length;
    if (lines > SCOPED_RULE_MAX_LINES) {
      oversized.push(`${rel} (${lines}/${SCOPED_RULE_MAX_LINES} lines)`);
    }
  }
  if (oversized.length > 0) {
    console.log("\n  [WARN] Scoped rules needing pruning/automation:");
    for (const item of oversized) console.log(`    - ${item}`);
  }
}

export async function runLearn(targetRoot: string, options: LearnOptions = {}): Promise<number> {
  const inboxFile = Bun.file(join(targetRoot, ".harness/memory/lessons.jsonl"));
  if (!(await inboxFile.exists())) {
    console.error("Missing .harness/memory/lessons.jsonl (run `dev-harness install`).");
    return 1;
  }

  const { active, promotedLines, keptLines, parseErrors } = parseLessons(await inboxFile.text());
  const readyToPromote = active.filter((item) => item.count >= 2);
  const watching = active.filter((item) => item.count < 2);

  console.log(`Self-Learning Inbox Analysis (${targetRoot})\n`);
  console.log(
    `  Active lessons: ${active.length} | Ready to promote (count >= 2): ${readyToPromote.length} | Promoted awaiting prune: ${promotedLines.length}`,
  );
  if (parseErrors > 0) {
    console.log(`  [WARN] ${parseErrors} malformed JSONL line(s) skipped in lessons.jsonl`);
  }
  if (options.prune) await prunePromotedLessons(targetRoot, keptLines, promotedLines);

  if (readyToPromote.length > 0) {
    console.log("\n  Promotion Candidates (require human approval):");
    for (const item of readyToPromote) {
      console.log(
        `    - [${item.id}] (${item.layer}, count=${item.count}) -> target: ${item.promotion_target}`,
      );
      console.log(`      Anti-pattern: ${item.anti_pattern}`);
      console.log(`      Pattern:      ${item.pattern}`);
    }
  } else {
    console.log("  No lessons ready for promotion yet (threshold: count >= 2).");
  }
  if (watching.length > 0) {
    console.log(`\n  Monitoring (${watching.length} single-occurrence lesson(s)).`);
  }
  await reportOversizedScopedRules(targetRoot);
  return 0;
}
