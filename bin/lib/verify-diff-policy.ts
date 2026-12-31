import { runProcess } from "./exec.ts";
import type { DatabaseEngine } from "./frontmatter.ts";

export type ViolationCategory = "sensitive" | "sql" | "deps" | "hooks" | "harness" | "public-route";

export interface CategorizedViolation {
  readonly category: ViolationCategory;
  readonly message: string;
}

export interface AddedDiffLine {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export const HARNESS_CONTROL_PLANE_PATTERNS = [
  ".harness/AGENT.md",
  ".harness/contracts/**",
  ".harness/prompts/**",
  ".harness/rules/**",
  ".harness/sgconfig.yml",
  ".harness/ecosystem.json",
  ".harness/manifest.lock.json",
  ".harness/mcp-allowlist.json",
  ".harness/memory/prod-readiness.json",
  ".harness/kickoff/**",
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".cursor/rules/**",
  ".windsurfrules",
  ".github/copilot-instructions.md",
  ".github/workflows/**",
  ".github/CODEOWNERS",
  "lefthook.yml",
  "biome.json",
  "tsconfig.json",
  "bunfig.toml",
  ".gitleaks.toml",
  "knip.json",
  ".golangci.yml",
  "vite.config.ts",
  "frontend/biome.json",
  "frontend/tsconfig.json",
  "frontend/bunfig.toml",
  "frontend/knip.json",
  "frontend/vite.config.ts",
] as const;

const KNOWN_SCOPES = new Set<string>([
  "sensitive",
  "sql",
  "deps",
  "hooks",
  "harness",
  "public-route",
  "all",
]);

const DEFAULT_UNSCOPED_ALLOW = new Set<ViolationCategory>(["sensitive", "deps", "sql"]);
const ESCALATION_TICKET_RE = /^(?:#\d+|[A-Z]{2,10}-\d+|INC-\d+)$/;
const PUBLIC_ROUTE_PATH_RE =
  /^(?:(?:frontend\/)?src\/routes\/(?:.+\/)?\+(?:server|page\.server)\.ts|internal\/transport\/http\/.+\.go)$/;
const PUBLIC_ROUTE_ANNOTATION_RE = /\/\/\s*@public-route\s*:/;

const UNSAFE_SQL_MIGRATION_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "DROP TABLE/COLUMN or TRUNCATE",
    regex: /\b(?:DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE(?:\s+TABLE)?)\b/i,
  },
  { label: "DROP SCHEMA/DATABASE", regex: /\bDROP\s+(?:SCHEMA|DATABASE)\b/i },
  {
    label: "DROP/ALTER POLICY or DISABLE ROW LEVEL SECURITY",
    regex: /\b(?:DROP\s+POLICY|ALTER\s+POLICY|DISABLE\s+ROW\s+LEVEL\s+SECURITY)\b/i,
  },
  {
    label: "DISABLE TRIGGER (bypasses audit/integrity trigger)",
    regex: /\bALTER\s+TABLE\s+[\w."]+\s+DISABLE\s+TRIGGER\b/i,
  },
  {
    label: "GRANT/ALTER/CREATE SUPERUSER or non-backup BYPASSRLS role",
    regex:
      /\b(?:ALTER|CREATE)\s+(?:ROLE|USER)\b[^;]*\bSUPERUSER\b|\bGRANT\s+SUPERUSER\b|\b(?:ALTER|CREATE)\s+(?:ROLE|USER)\s+(?!app_backup\b)[^;]*\bBYPASSRLS\b/i,
  },
  { label: "GRANT privileges TO PUBLIC", regex: /\bGRANT\s+[^;]+\bTO\s+PUBLIC\b/i },
  { label: "RENAME COLUMN/TABLE (breaks zero-downtime)", regex: /\bRENAME\s+(?:COLUMN|TO)\b/i },
  {
    label: "ALTER COLUMN ... TYPE (locks table)",
    regex: /\bALTER\s+COLUMN\s+[\w."]+\s+(?:SET\s+DATA\s+)?TYPE\b/i,
  },
  {
    label: "ADD COLUMN ... NOT NULL without DEFAULT",
    regex: /\bADD\s+(?:COLUMN\s+)?[\w."]+\s+[^;]*\bNOT\s+NULL\b(?![^;]*\bDEFAULT\b)/i,
  },
];

const NON_CONCURRENT_INDEX_RE =
  /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)(?:IF\s+NOT\s+EXISTS\s+)?(?:[\w."'`]+\s+)?ON\s+(?:ONLY\s+)?([\w."'`]+)/gi;
const CREATE_TABLE_RE =
  /\bCREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."'`]+)/gi;
const MYSQL_UNSAFE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "MySQL DROP DATABASE or GRANT ALL PRIVILEGES ON *.*",
    regex: /\bGRANT\s+ALL\s+PRIVILEGES\s+ON\s+\*\.\*/i,
  },
];
const MONGO_UNSAFE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "MongoDB dropDatabase()/dropCollection()",
    regex: /\.\s*(?:dropDatabase|dropCollection)\s*\(/,
  },
];

function normalizeSqlIdent(raw: string): string {
  return raw.replace(/["'`]/g, "").trim().toLowerCase();
}

function hasUnpairedDropTrigger(sqlText: string): boolean {
  for (const match of sqlText.matchAll(/\bDROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?([\w."]+)/gi)) {
    const rawName = (match[1] ?? "").split(".").pop() ?? "";
    if (!rawName) continue;
    const escaped = rawName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`\\bCREATE\\s+TRIGGER\\s+${escaped}\\b`, "i").test(sqlText)) return true;
  }
  return false;
}

function hasUnsafeSecurityDefiner(sqlText: string): boolean {
  const fnRe = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b[\s\S]*?(?:\$\$[\s\S]*?\$\$|;)/gi;
  for (const match of sqlText.matchAll(fnRe)) {
    const block = match[0] ?? "";
    if (/\bSECURITY\s+DEFINER\b/i.test(block) && !/\bSET\s+search_path\s*=/i.test(block)) {
      return true;
    }
  }
  return false;
}

function hasWeakenedAuditTriggerFunction(sqlText: string): boolean {
  const fnRe =
    /\bCREATE\s+OR\s+REPLACE\s+FUNCTION\s+[\w."]*prevent_audit_log_mutation\b[\s\S]*?(?:\$\$[\s\S]*?\$\$|;)/gi;
  for (const match of sqlText.matchAll(fnRe)) {
    const block = match[0] ?? "";
    if (!/\bRAISE\s+EXCEPTION\b/i.test(block)) return true;
  }
  return false;
}

function findNonConcurrentIndexViolation(sqlText: string): string | null {
  const createdTables = new Set<string>();
  for (const match of sqlText.matchAll(CREATE_TABLE_RE)) {
    if (match[1]) createdTables.add(normalizeSqlIdent(match[1]));
  }
  for (const match of sqlText.matchAll(NON_CONCURRENT_INDEX_RE)) {
    const tableName = match[1] ? normalizeSqlIdent(match[1]) : "";
    if (tableName && createdTables.has(tableName)) continue;
    return `CREATE INDEX without CONCURRENTLY on existing table ('${match[0].replace(/\s+/g, " ").trim()}')`;
  }
  return null;
}

export function detectUnsafeSqlInText(
  sqlText: string,
  databaseEngine: DatabaseEngine = "postgresql",
): string[] {
  if (databaseEngine === "none") return [];
  if (databaseEngine === "mongodb") {
    return MONGO_UNSAFE_PATTERNS.filter((r) => r.regex.test(sqlText)).map((r) => r.label);
  }
  const findings: string[] = [];
  for (const rule of UNSAFE_SQL_MIGRATION_PATTERNS) {
    const match = sqlText.match(rule.regex);
    if (match?.[0]) findings.push(`${rule.label} ('${match[0].replace(/\s+/g, " ").trim()}')`);
  }
  if (databaseEngine === "postgresql") {
    const idx = findNonConcurrentIndexViolation(sqlText);
    if (idx) findings.push(idx);
    if (hasUnsafeSecurityDefiner(sqlText)) {
      findings.push("SECURITY DEFINER function without fixed SET search_path");
    }
  } else if (databaseEngine === "mysql") {
    findings.push(
      ...MYSQL_UNSAFE_PATTERNS.filter((r) => r.regex.test(sqlText)).map((r) => r.label),
    );
  }
  if (hasUnpairedDropTrigger(sqlText)) {
    findings.push("DROP TRIGGER without matching CREATE TRIGGER in same migration");
  }
  if (hasWeakenedAuditTriggerFunction(sqlText)) {
    findings.push("CREATE OR REPLACE audit trigger function without RAISE EXCEPTION");
  }
  return findings;
}

export function parseScopedEscalation(
  rawTicket: string | undefined,
  explicitScopes?: readonly string[],
): {
  ticket: string | undefined;
  scopes: Set<ViolationCategory | "all"> | null;
  error: string | null;
} {
  if (rawTicket === undefined) return { ticket: undefined, scopes: null, error: null };
  const parts = rawTicket.split(":");
  let scopePrefix: string | null = null;
  let ticket = rawTicket;
  if (parts.length === 2 && parts[0] && parts[1]) {
    scopePrefix = parts[0].toLowerCase();
    ticket = parts[1];
    if (!KNOWN_SCOPES.has(scopePrefix)) {
      return {
        ticket: undefined,
        scopes: null,
        error: `verify-diff FAIL: unknown escalation scope '${scopePrefix}' (allowed: ${[...KNOWN_SCOPES].join(", ")})`,
      };
    }
  }
  if (!ESCALATION_TICKET_RE.test(ticket)) {
    return {
      ticket: undefined,
      scopes: null,
      error: `verify-diff FAIL: --approved-escalation requires a valid ticket ID (e.g. INC-123, #42, SEC-9, or deps:SEC-9); got '${rawTicket}'`,
    };
  }
  const scopes = new Set<ViolationCategory | "all">();
  if (scopePrefix) scopes.add(scopePrefix as ViolationCategory | "all");
  for (const s of explicitScopes ?? []) {
    const clean = s.trim().toLowerCase();
    if (!KNOWN_SCOPES.has(clean)) {
      return {
        ticket: undefined,
        scopes: null,
        error: `verify-diff FAIL: unknown --escalation-scope '${clean}' (allowed: ${[...KNOWN_SCOPES].join(", ")})`,
      };
    }
    scopes.add(clean as ViolationCategory | "all");
  }
  return { ticket, scopes: scopes.size > 0 ? scopes : null, error: null };
}

export function isViolationAllowedByEscalation(
  category: ViolationCategory,
  hasEscalation: boolean,
  scopes: Set<ViolationCategory | "all"> | null,
): boolean {
  if (!hasEscalation) return false;
  if (scopes && scopes.size > 0) {
    return scopes.has("all") || scopes.has(category);
  }
  // Unscoped legacy tickets cover sensitive/deps/sql only, never hooks/harness/public-route.
  return DEFAULT_UNSCOPED_ALLOW.has(category);
}

interface DiffCursor {
  file: string;
  line: number;
}

function advanceDiffHeader(raw: string, cursor: DiffCursor): boolean {
  if (raw.startsWith("diff --git ")) {
    cursor.file = raw.match(/^diff --git a\/.+ b\/(.+)$/)?.[1]?.trim() ?? "";
    cursor.line = 0;
    return true;
  }
  if (raw.startsWith("+++ ")) {
    const target = raw.slice(4).trim();
    if (target !== "/dev/null") cursor.file = target.replace(/^b\//, "");
    return true;
  }
  if (raw.startsWith("@@ ")) {
    const num = raw.match(/\+(\d+)(?:,\d+)?/)?.[1];
    cursor.line = num ? Number.parseInt(num, 10) : 0;
    return true;
  }
  return false;
}

export function parseAddedDiffLines(diffText: string): AddedDiffLine[] {
  const added: AddedDiffLine[] = [];
  const cursor: DiffCursor = { file: "", line: 0 };
  for (const raw of diffText.replace(/\r\n/g, "\n").split("\n")) {
    if (advanceDiffHeader(raw, cursor)) continue;
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      added.push({ file: cursor.file, line: Math.max(cursor.line, 1), text: raw.slice(1) });
      if (cursor.line > 0) cursor.line += 1;
    } else if (!raw.startsWith("-") && !raw.startsWith("\\") && cursor.line > 0) {
      cursor.line += 1;
    }
  }
  return added;
}

export function detectAddedPublicRoutes(
  addedLines: readonly AddedDiffLine[],
): CategorizedViolation[] {
  const out: CategorizedViolation[] = [];
  for (const entry of addedLines) {
    if (!entry.file || !PUBLIC_ROUTE_PATH_RE.test(entry.file)) continue;
    if (PUBLIC_ROUTE_ANNOTATION_RE.test(entry.text)) {
      out.push({
        category: "public-route",
        message: `${entry.file}:+${entry.line}: new '@public-route:' bypass added without --approved-escalation public-route:<TICKET-ID>`,
      });
    }
  }
  return out;
}

interface BudgetNumbers {
  archIssues: number;
  softWarnings: number;
  astGrepIssues: number;
}

function parseBudgetNumbers(raw: string): BudgetNumbers | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.archIssues !== "number" || typeof obj.softWarnings !== "number") return null;
    return {
      archIssues: obj.archIssues,
      softWarnings: obj.softWarnings,
      astGrepIssues: typeof obj.astGrepIssues === "number" ? obj.astGrepIssues : 0,
    };
  } catch {
    return null;
  }
}

export async function checkDebtBudgetMonotonic(
  targetRoot: string,
  baseRef: string | undefined,
): Promise<{ allowWithoutEscalation: boolean; violation: CategorizedViolation | null }> {
  if (!baseRef) {
    return {
      allowWithoutEscalation: false,
      violation: {
        category: "harness",
        message:
          ".harness/debt-budget.json: modified without --base comparison or --approved-escalation harness:<TICKET-ID>",
      },
    };
  }
  const baseRes = await runProcess(["git", "show", `${baseRef}:.harness/debt-budget.json`], {
    cwd: targetRoot,
  });
  if (baseRes.exitCode !== 0) {
    return {
      allowWithoutEscalation: false,
      violation: {
        category: "harness",
        message:
          ".harness/debt-budget.json: newly introduced debt budget requires --approved-escalation harness:<TICKET-ID>",
      },
    };
  }
  const currentFile = Bun.file(`${targetRoot}/.harness/debt-budget.json`);
  const baseBudget = parseBudgetNumbers(baseRes.stdout);
  const currBudget = (await currentFile.exists())
    ? parseBudgetNumbers(await currentFile.text())
    : null;
  if (!baseBudget || !currBudget) {
    return {
      allowWithoutEscalation: false,
      violation: {
        category: "harness",
        message: ".harness/debt-budget.json: malformed schema compared to base branch",
      },
    };
  }
  const increased: string[] = [];
  if (currBudget.archIssues > baseBudget.archIssues) {
    increased.push(`archIssues ${baseBudget.archIssues}->${currBudget.archIssues}`);
  }
  if (currBudget.softWarnings > baseBudget.softWarnings) {
    increased.push(`softWarnings ${baseBudget.softWarnings}->${currBudget.softWarnings}`);
  }
  if (currBudget.astGrepIssues > baseBudget.astGrepIssues) {
    increased.push(`astGrepIssues ${baseBudget.astGrepIssues}->${currBudget.astGrepIssues}`);
  }
  if (increased.length > 0) {
    return {
      allowWithoutEscalation: false,
      violation: {
        category: "harness",
        message: `.harness/debt-budget.json: ceiling increased (${increased.join(", ")}) without --approved-escalation harness:<TICKET-ID>`,
      },
    };
  }
  return { allowWithoutEscalation: true, violation: null };
}

const PROTECTED_STATE_FIELDS = [
  "stack_level",
  "toolchain_profile",
  "database_engine",
  "multitenancy",
  "i18n_enabled",
] as const;

function readStateField(text: string, field: string): string | null {
  const m = text.match(new RegExp(`^\\s*${field}:\\s*["']?([^"'\\r\\n#]+)["']?`, "m"));
  return m?.[1]?.trim() ?? null;
}

export async function checkAgentStateMonotonic(
  targetRoot: string,
  baseRef: string | undefined,
): Promise<CategorizedViolation | null> {
  const ref = baseRef ?? "HEAD";
  const baseRes = await runProcess(["git", "show", `${ref}:.harness/AGENT_STATE.md`], {
    cwd: targetRoot,
  });
  if (baseRes.exitCode !== 0) return null;
  const currFile = Bun.file(`${targetRoot}/.harness/AGENT_STATE.md`);
  if (!(await currFile.exists())) {
    return {
      category: "harness",
      message: ".harness/AGENT_STATE.md: deleted without --approved-escalation harness:<TICKET-ID>",
    };
  }
  const currText = await currFile.text();
  const changed: string[] = [];
  for (const field of PROTECTED_STATE_FIELDS) {
    const prevVal = readStateField(baseRes.stdout, field);
    const nextVal = readStateField(currText, field);
    if (prevVal !== nextVal) changed.push(`${field}: '${prevVal ?? ""}'->'${nextVal ?? ""}'`);
  }
  if (changed.length === 0) return null;
  return {
    category: "harness",
    message: `.harness/AGENT_STATE.md: protected posture field(s) changed (${changed.join(", ")}) without --approved-escalation harness:<TICKET-ID>`,
  };
}
