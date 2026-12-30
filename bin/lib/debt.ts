import { join, relative, resolve } from "node:path";
import { pathExists } from "./fs-ops.ts";
import { DECISIONS_SOFT_MAX_LINES, WIKI_STALE_DAYS } from "./manifest.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

const DECISIONS_DIR_SOFT_MAX_FILES = 50;

interface DebtBudgetSnapshot {
  updatedAt: string;
  archIssues: number;
  softWarnings: number;
  astGrepIssues?: number;
}

export interface DebtMetrics {
  archIssues: number;
  softWarnings: number;
  astGrepIssues?: number;
}

export interface DebtRatchetOptions {
  snapshotDebt?: boolean;
  todayIso?: string;
}

interface FlagEntry {
  name: string;
  owner?: string;
  sunset_date?: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDebtBudgetSnapshot(value: unknown): value is DebtBudgetSnapshot {
  const validAst =
    value !== null &&
    typeof value === "object" &&
    (!("astGrepIssues" in value) ||
      (typeof value.astGrepIssues === "number" && Number.isFinite(value.astGrepIssues)));
  return (
    isRecord(value) &&
    typeof value.updatedAt === "string" &&
    typeof value.archIssues === "number" &&
    Number.isFinite(value.archIssues) &&
    typeof value.softWarnings === "number" &&
    Number.isFinite(value.softWarnings) &&
    validAst
  );
}

function parseFlagEntries(raw: unknown): FlagEntry[] | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name === "string") {
    return [
      {
        name: raw.name,
        owner: typeof raw.owner === "string" ? raw.owner : undefined,
        sunset_date: typeof raw.sunset_date === "string" ? raw.sunset_date : undefined,
      },
    ];
  }
  if (!Array.isArray(raw.flags)) return null;
  const entries: FlagEntry[] = [];
  for (const item of raw.flags) {
    if (!isRecord(item) || typeof item.name !== "string") return null;
    entries.push({
      name: item.name,
      owner: typeof item.owner === "string" ? item.owner : undefined,
      sunset_date: typeof item.sunset_date === "string" ? item.sunset_date : undefined,
    });
  }
  return entries;
}

function daysBetween(olderIso: string, newerIso: string): number {
  const t1 = Date.parse(`${olderIso}T00:00:00Z`);
  const t2 = Date.parse(`${newerIso}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.floor((t2 - t1) / 86_400_000);
}

async function auditExemplarFile(
  targetRoot: string,
  relPath: string,
  issues: string[],
): Promise<void> {
  const file = Bun.file(join(targetRoot, relPath));
  if (!(await file.exists())) return;
  const text = await file.text();

  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    let candidate: string | undefined;
    if (line.trim().startsWith("|")) {
      const cols = line.split("|").map((c) => c.trim());
      candidate = (cols[2] ?? "").match(/`([^`]+)`/)?.[1]?.trim();
    } else {
      candidate = line.match(/^(?:path|file|pointer)\s*:\s*["'`]?([^"'`\s]+)["'`]?/i)?.[1]?.trim();
    }
    if (!candidate || candidate.startsWith("[") || candidate.includes("<")) continue;
    if (!candidate.includes("/") && !candidate.includes(".")) continue;
    const resolved = resolve(targetRoot, candidate);
    if (relative(targetRoot, resolved).startsWith("..")) {
      issues.push(`${relPath}: pointer '${candidate}' escapes project root`);
    } else if (!(await pathExists(resolved))) {
      issues.push(`${relPath}: stale golden pointer '${candidate}' (file does not exist)`);
    }
  }
}

export async function checkExemplarsIntegrity(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  await auditExemplarFile(targetRoot, ".harness/memory/EXEMPLARS.md", issues);
  for (const rel of await listSortedGlob(".harness/memory/exemplars/*.md", targetRoot)) {
    await auditExemplarFile(targetRoot, rel, issues);
  }
  return issues;
}

async function checkDocSunsetDate(
  targetRoot: string,
  relPath: string,
  todayIso: string,
  issues: string[],
): Promise<void> {
  const file = Bun.file(join(targetRoot, relPath));
  if (!(await file.exists())) return;
  const text = await file.text();
  for (const match of text.matchAll(/sunset_date\s*:\s*["']?(\d{4}-\d{2}-\d{2})["']?/gi)) {
    const dateStr = match[1] ?? "";
    if (ISO_DATE_RE.test(dateStr) && dateStr < todayIso) {
      issues.push(`${relPath}: expired exception sunset_date '${dateStr}' (today is ${todayIso})`);
    }
  }
}

async function auditSingleFlagRegistryFile(
  targetRoot: string,
  relPath: string,
  todayIso: string,
  issues: string[],
): Promise<void> {
  const regFile = Bun.file(join(targetRoot, relPath));
  if (!(await regFile.exists())) return;
  try {
    const flags = parseFlagEntries(await regFile.json());
    if (!flags) {
      issues.push(`${relPath}: invalid schema (expected { flags: [...] } or single flag object)`);
      return;
    }
    for (const flag of flags) {
      if (!flag.sunset_date || !ISO_DATE_RE.test(flag.sunset_date)) {
        issues.push(`${relPath}: flag '${flag.name}' missing valid YYYY-MM-DD sunset_date`);
      } else if (flag.sunset_date < todayIso) {
        issues.push(
          `${relPath}: zombie feature flag '${flag.name}' expired on ${flag.sunset_date}`,
        );
      }
    }
  } catch {
    issues.push(`${relPath}: invalid JSON format`);
  }
}

async function checkFlagRegistrySunsets(
  targetRoot: string,
  todayIso: string,
  issues: string[],
): Promise<void> {
  await auditSingleFlagRegistryFile(targetRoot, "shared/flags/registry.json", todayIso, issues);
  for (const rel of await listSortedGlob("shared/flags/registry.d/*.json", targetRoot)) {
    await auditSingleFlagRegistryFile(targetRoot, rel, todayIso, issues);
  }
}

export async function checkSunsetDates(
  targetRoot: string,
  todayIso = new Date().toISOString().slice(0, 10),
): Promise<string[]> {
  const issues: string[] = [];
  await checkDocSunsetDate(targetRoot, "docs/STACK_ADJUSTMENT.md", todayIso, issues);
  await checkDocSunsetDate(targetRoot, "docs/DESIGN_BRIEF.md", todayIso, issues);
  for (const adrRel of await listSortedGlob(".harness/memory/decisions/*.md", targetRoot)) {
    await checkDocSunsetDate(targetRoot, adrRel, todayIso, issues);
  }
  await checkFlagRegistrySunsets(targetRoot, todayIso, issues);
  return issues;
}

const PINNED_HARNESS_FILES = ["package.json", "lefthook.yml", ".github/workflows/ci.yml"] as const;
const FLOATING_HARNESS_RE =
  /github:alan-vidal\/dev-harness(?![#@](?:v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|v\{\{HARNESS_VERSION\}\}|[0-9a-f]{40}))/g;

export async function checkHarnessVersionDrift(
  targetRoot: string,
  currentVersion: string,
): Promise<string[]> {
  const issues: string[] = [];
  const expectedTag = `dev-harness#v${currentVersion}`;
  for (const relPath of PINNED_HARNESS_FILES) {
    const file = Bun.file(join(targetRoot, relPath));
    if (!(await file.exists())) continue;
    const text = await file.text();
    for (const match of text.matchAll(/dev-harness#v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)) {
      const pinned = match[0];
      if (pinned !== expectedTag) {
        issues.push(
          `${relPath}: pinned '${pinned}' drifts from installed harness '${expectedTag}' (run 'dev-harness update')`,
        );
      }
    }
    if (FLOATING_HARNESS_RE.test(text)) {
      issues.push(
        `${relPath}: unpinned floating 'github:alan-vidal/dev-harness' reference detected (pin to 'github:alan-vidal/${expectedTag}' or run 'dev-harness update')`,
      );
    }
    FLOATING_HARNESS_RE.lastIndex = 0;
  }
  return issues;
}

async function checkUnprunedLessons(targetRoot: string): Promise<string | null> {
  let promotedCount = 0;
  const lessonsFile = Bun.file(join(targetRoot, ".harness/memory/lessons.jsonl"));
  if (await lessonsFile.exists()) {
    for (const line of (await lessonsFile.text()).split("\n")) {
      if (line.includes('"status":"promoted"') || line.includes('"status": "promoted"')) {
        promotedCount += 1;
      }
    }
  }
  for (const rel of await listSortedGlob(".harness/memory/lessons/*.json", targetRoot)) {
    const text = await Bun.file(join(targetRoot, rel)).text();
    if (/"status"\s*:\s*"promoted"/.test(text)) promotedCount += 1;
  }
  return promotedCount > 10
    ? `.harness/memory/lessons/: ${promotedCount} promoted records unpruned (run 'dev-harness learn --prune')`
    : null;
}

async function checkStaleWikiArticles(
  targetRoot: string,
  todayIso: string,
): Promise<string | null> {
  const wikiIndex = Bun.file(join(targetRoot, "docs/wiki/index.md"));
  if (!(await wikiIndex.exists())) return null;
  let staleArticles = 0;
  for (const match of (await wikiIndex.text()).matchAll(/`(\d{4}-\d{2}-\d{2})`/g)) {
    if (match[1] && daysBetween(match[1], todayIso) > WIKI_STALE_DAYS) staleArticles += 1;
  }
  return staleArticles > 0
    ? `docs/wiki/index.md: ${staleArticles} wiki article(s) older than ${WIKI_STALE_DAYS} days (review/prune stale domain docs)`
    : null;
}

export async function checkMemoryFreshness(
  targetRoot: string,
  todayIso = new Date().toISOString().slice(0, 10),
): Promise<string[]> {
  const warnings: string[] = [];
  const decFile = Bun.file(join(targetRoot, ".harness/memory/DECISIONS.md"));
  if (await decFile.exists()) {
    const lines = (await decFile.text()).replace(/\r\n/g, "\n").split("\n").length;
    if (lines > DECISIONS_SOFT_MAX_LINES) {
      warnings.push(
        `.harness/memory/DECISIONS.md: ${lines} lines exceeds ${DECISIONS_SOFT_MAX_LINES} (archive old ADRs to DECISIONS_ARCHIVE.md)`,
      );
    }
  }
  const decisionFiles = await listSortedGlob(".harness/memory/decisions/*.md", targetRoot);
  if (decisionFiles.length > DECISIONS_DIR_SOFT_MAX_FILES) {
    warnings.push(
      `.harness/memory/decisions/: ${decisionFiles.length} ADR files exceeds ${DECISIONS_DIR_SOFT_MAX_FILES} (consolidate or archive superseded ADRs)`,
    );
  }
  const lessonsWarn = await checkUnprunedLessons(targetRoot);
  if (lessonsWarn) warnings.push(lessonsWarn);
  const wikiWarn = await checkStaleWikiArticles(targetRoot, todayIso);
  if (wikiWarn) warnings.push(wikiWarn);
  return warnings;
}

function compareDebtAgainstBudget(
  current: DebtMetrics,
  budget: DebtBudgetSnapshot,
): { issues: string[]; message: string } {
  const issues: string[] = [];
  const currentAst = current.astGrepIssues ?? 0;
  const budgetAst = budget.astGrepIssues ?? 0;
  if (current.archIssues > budget.archIssues) {
    issues.push(
      `Debt ratchet violated: archIssues increased from ${budget.archIssues} to ${current.archIssues} (fix new debt or tighten .harness/debt-budget.json)`,
    );
  }
  if (current.softWarnings > budget.softWarnings) {
    issues.push(
      `Debt ratchet violated: softWarnings increased from ${budget.softWarnings} to ${current.softWarnings}`,
    );
  }
  if (currentAst > budgetAst) {
    issues.push(
      `Debt ratchet violated: astGrepIssues increased from ${budgetAst} to ${currentAst} (fix new AST violations)`,
    );
  }
  const improved =
    current.archIssues < budget.archIssues ||
    current.softWarnings < budget.softWarnings ||
    currentAst < budgetAst;
  const stats = `${current.archIssues}/${budget.archIssues} issues, ${current.softWarnings}/${budget.softWarnings} warnings, ${currentAst}/${budgetAst} ast-grep`;
  return {
    issues,
    message: improved
      ? `Debt reduced below budget (${stats}) - run 'check --arch --snapshot-debt' to lock in gains`
      : `within budget (${stats})`,
  };
}

export async function evaluateDebtRatchet(
  targetRoot: string,
  current: DebtMetrics,
  options: DebtRatchetOptions = {},
): Promise<{ issues: string[]; message: string | null }> {
  const budgetPath = join(targetRoot, ".harness/debt-budget.json");
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);

  if (options.snapshotDebt) {
    const snap: DebtBudgetSnapshot = {
      updatedAt: todayIso,
      archIssues: current.archIssues,
      softWarnings: current.softWarnings,
      astGrepIssues: current.astGrepIssues ?? 0,
    };
    await Bun.write(budgetPath, `${JSON.stringify(snap, null, 2)}\n`);
    return {
      issues: [],
      message: `Recorded .harness/debt-budget.json ceiling (archIssues=${snap.archIssues}, softWarnings=${snap.softWarnings}, astGrepIssues=${snap.astGrepIssues}) - commit .harness/debt-budget.json before running 'verify-diff'`,
    };
  }

  const budgetFile = Bun.file(budgetPath);
  if (!(await budgetFile.exists())) return { issues: [], message: null };

  try {
    const parsed: unknown = await budgetFile.json();
    if (!isDebtBudgetSnapshot(parsed)) {
      return { issues: [".harness/debt-budget.json: invalid budget schema"], message: null };
    }
    return compareDebtAgainstBudget(current, parsed);
  } catch {
    return { issues: [".harness/debt-budget.json: invalid JSON"], message: null };
  }
}
