import { rm } from "node:fs/promises";
import { join } from "node:path";
import { SCOPED_RULE_MAX_LINES } from "./manifest.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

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

interface ParsedInbox {
  active: LessonRecord[];
  promotedLines: string[];
  keptLines: string[];
  promotedFiles: string[];
  parseErrors: number;
}

function hasStringField(obj: object, key: string): boolean {
  return key in obj && typeof Reflect.get(obj, key) === "string";
}

export function isLessonRecord(value: unknown): value is LessonRecord {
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

function parseJsonlLessons(content: string, out: ParsedInbox): void {
  for (const rawLine of content.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isLessonRecord(parsed)) {
        out.parseErrors += 1;
        out.keptLines.push(line);
        continue;
      }
      if (parsed.status === "promoted") {
        out.promotedLines.push(line);
      } else {
        out.keptLines.push(line);
        if (parsed.status !== "template") out.active.push(parsed);
      }
    } catch {
      out.parseErrors += 1;
      out.keptLines.push(line);
    }
  }
}

async function loadAllLessons(targetRoot: string): Promise<ParsedInbox | null> {
  const inboxFile = Bun.file(join(targetRoot, ".harness/memory/lessons.jsonl"));
  const dirFiles = await listSortedGlob(".harness/memory/lessons/*.json", targetRoot);
  if (!(await inboxFile.exists()) && dirFiles.length === 0) return null;

  const out: ParsedInbox = {
    active: [],
    promotedLines: [],
    keptLines: [],
    promotedFiles: [],
    parseErrors: 0,
  };
  if (await inboxFile.exists()) parseJsonlLessons(await inboxFile.text(), out);

  for (const rel of dirFiles) {
    try {
      const parsed: unknown = await Bun.file(join(targetRoot, rel)).json();
      if (!isLessonRecord(parsed)) {
        out.parseErrors += 1;
        continue;
      }
      if (parsed.status === "promoted") {
        out.promotedLines.push(JSON.stringify(parsed));
        out.promotedFiles.push(rel);
      } else if (parsed.status !== "template") {
        out.active.push(parsed);
      }
    } catch {
      out.parseErrors += 1;
    }
  }
  return out;
}

async function prunePromotedLessons(targetRoot: string, inbox: ParsedInbox): Promise<void> {
  if (inbox.promotedLines.length === 0) {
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
  await Bun.write(archivePath, `${prefix}${inbox.promotedLines.join("\n")}\n`);
  if (await Bun.file(inboxPath).exists()) {
    await Bun.write(inboxPath, inbox.keptLines.length > 0 ? `${inbox.keptLines.join("\n")}\n` : "");
  }
  for (const rel of inbox.promotedFiles) await rm(join(targetRoot, rel), { force: true });
  console.log(
    `  [PRUNED] Archived ${inbox.promotedLines.length} promoted lesson(s) to .harness/memory/lessons.archive.jsonl.`,
  );
}

async function reportOversizedScopedRules(targetRoot: string): Promise<void> {
  const oversized: string[] = [];
  for (const rel of await listSortedGlob(".harness/memory/rules/*.md", targetRoot)) {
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
  const inbox = await loadAllLessons(targetRoot);
  if (!inbox) {
    console.error(
      "Missing .harness/memory/lessons.jsonl or .harness/memory/lessons/ (run `dev-harness install`).",
    );
    return 1;
  }
  const readyToPromote = inbox.active.filter((item) => item.count >= 2);
  const watching = inbox.active.filter((item) => item.count < 2);

  console.log(`Self-Learning Inbox Analysis (${targetRoot})\n`);
  console.log(
    `  Active lessons: ${inbox.active.length} | Ready to promote (count >= 2): ${readyToPromote.length} | Promoted awaiting prune: ${inbox.promotedLines.length}`,
  );
  if (inbox.parseErrors > 0) {
    console.log(`  [WARN] ${inbox.parseErrors} malformed lesson record(s) skipped`);
  }
  if (options.prune) await prunePromotedLessons(targetRoot, inbox);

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
