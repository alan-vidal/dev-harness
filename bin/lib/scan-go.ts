import { join } from "node:path";
import { lineAtOffset } from "./line-utils.ts";
import { HARD_SERVICE_MAX_LOC, HARD_SHARED_MAX_LOC } from "./manifest.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

interface GoFileContext {
  relPath: string;
  ownerModule: string | null;
  graphKey: string | null;
  hasAstGrep: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
}

const GO_DOMAIN_FORBIDDEN_IMPORTS =
  /(?:\/(?:application|infrastructure)(?:\/|$)|internal\/transport|github\.com\/jackc\/pgx|^database\/sql$|^net\/http$|github\.com\/go-chi\/chi|connectrpc\.com\/connect|github\.com\/valkey-io\/valkey-go|github\.com\/redis\/go-redis)/;
const GO_DB_DRIVER_IMPORTS = /(?:github\.com\/jackc\/pgx|^database\/sql$)/;
const GO_CACHE_CLIENT_IMPORTS =
  /(?:github\.com\/valkey-io\/valkey-go|github\.com\/redis\/go-redis)/;
const GO_AI_SDK_IMPORTS =
  /(?:google\.golang\.org\/genai|github\.com\/openai\/openai-go|github\.com\/anthropics\/anthropic-sdk-go)/;

export function extractGoImports(source: string): string[] {
  const imports: string[] = [];
  for (const match of source.matchAll(/^\s*import\s+(?:[A-Za-z0-9_.]+\s+)?"([^"]+)"/gm)) {
    if (match[1]) imports.push(match[1]);
  }
  for (const block of source.matchAll(/import\s*\(([\s\S]*?)\)/g)) {
    for (const line of (block[1] ?? "").split("\n")) {
      const m = line.match(/"([^"]+)"/);
      if (m?.[1]) imports.push(m[1]);
    }
  }
  return imports;
}

function checkGoLayerImports(ctx: GoFileContext, spec: string): void {
  const { relPath, ownerModule, issues } = ctx;
  if (!relPath.startsWith("internal/shared/cache/") && GO_CACHE_CLIENT_IMPORTS.test(spec)) {
    issues.push(
      `${relPath}: cache client must be isolated inside internal/shared/cache/ (${spec})`,
    );
  }
  if (!ownerModule) return;
  if (
    relPath.startsWith(`internal/modules/${ownerModule}/application/`) &&
    GO_DB_DRIVER_IMPORTS.test(spec)
  ) {
    issues.push(
      `${relPath}: Go application layer must not import DB drivers directly; inject repository interface (${spec})`,
    );
  }
  if (
    relPath.startsWith(`internal/modules/${ownerModule}/domain/`) &&
    GO_DOMAIN_FORBIDDEN_IMPORTS.test(spec)
  ) {
    issues.push(
      `${relPath}: Go domain layer must not import infrastructure/DB/transport (${spec})`,
    );
  }
}

function checkGoImportSpec(ctx: GoFileContext, spec: string): void {
  const { relPath, ownerModule, graphKey, graph, issues } = ctx;
  const deepMatch = spec.match(
    /internal\/modules\/([^/]+)\/(domain|application|infrastructure)(?:\/|$)/,
  );
  if (deepMatch?.[1] && deepMatch[2] && deepMatch[1] !== ownerModule) {
    issues.push(
      `${relPath}: forbidden Go deep import into module '${deepMatch[1]}/${deepMatch[2]}' (${spec})`,
    );
  }
  const targetModMatch = spec.match(/internal\/modules\/([^/]+)(?:\/|$)/);
  if (graphKey && targetModMatch?.[1] && targetModMatch[1] !== ownerModule) {
    graph.get(graphKey)?.add(`go:${targetModMatch[1]}`);
  }
  if (relPath.startsWith("internal/shared/") && targetModMatch?.[1]) {
    issues.push(
      `${relPath}: internal/shared/ must not import business module '${targetModMatch[1]}' (${spec})`,
    );
  }
  if (
    relPath.startsWith("internal/transport/") &&
    /(?:github\.com\/jackc\/pgx|^database\/sql$)/.test(spec)
  ) {
    issues.push(`${relPath}: forbidden DB driver import in internal/transport/ (${spec})`);
  }
  if (
    GO_AI_SDK_IMPORTS.test(spec) &&
    (relPath.startsWith("internal/transport/") ||
      (ownerModule !== null && relPath.startsWith(`internal/modules/${ownerModule}/domain/`)))
  ) {
    issues.push(`${relPath}: forbidden Go LLM SDK import outside internal/modules/ai/ (${spec})`);
  }
  checkGoLayerImports(ctx, spec);
}

function stripGoComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, (m) => " ".repeat(m.length));
}

function checkGoLineHygiene(
  relPath: string,
  lines: readonly string[],
  hasAstGrep: boolean,
  issues: string[],
): void {
  if (hasAstGrep) return;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/\/\/nolint\b/.test(line) && !/\/\/nolint:[a-z0-9,_-]+\s*\/\/\s*.{12,}/i.test(line)) {
      issues.push(
        `${relPath}:${i + 1}: unjustified //nolint without '//nolint:<linter> // <reason >= 12 chars>'`,
      );
    }
    if (
      /\/\/.*\b(?:TODO|FIXME)\b/.test(line) &&
      !/\b(?:TODO|FIXME)\((?:#\d+|[A-Z]{2,10}-\d+)\)/.test(line)
    ) {
      issues.push(`${relPath}:${i + 1}: unticketed TODO/FIXME detected (use TODO(#123): format)`);
    }
  }
}

function checkGoHygiene(ctx: GoFileContext, content: string): void {
  const { relPath, ownerModule, hasAstGrep, issues } = ctx;
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const isGoModuleLogic =
    ownerModule !== null &&
    !relPath.endsWith(".sql.go") &&
    (relPath.startsWith(`internal/modules/${ownerModule}/application/`) ||
      relPath.startsWith(`internal/modules/${ownerModule}/domain/`) ||
      relPath.startsWith(`internal/modules/${ownerModule}/infrastructure/`));
  if (isGoModuleLogic && lines.length > HARD_SERVICE_MAX_LOC) {
    issues.push(
      `${relPath}: ${lines.length} LOC exceeds hard service ceiling (${HARD_SERVICE_MAX_LOC} LOC)`,
    );
  }
  if (relPath.startsWith("internal/shared/") && lines.length > HARD_SHARED_MAX_LOC) {
    issues.push(
      `${relPath}: ${lines.length} LOC exceeds hard shared/ ceiling (${HARD_SHARED_MAX_LOC} LOC)`,
    );
  }
  checkGoLineHygiene(relPath, lines, hasAstGrep, issues);
  if (
    !hasAstGrep &&
    relPath !== "internal/modules/core/domain/rbac.go" &&
    /\b(?:role|userRole|actorRole)\s*==\s*"(?:admin|super_admin|superadmin|root)"/.test(content)
  ) {
    issues.push(`${relPath}: hardcoded role check detected (use auth.RequirePermission)`);
  }
}

const GO_AUTH_CALL_RE = /\b(?:RequirePermission|auth\.FromContext|VerifySession)\s*\(/;

function checkGoHttpHandlers(
  relPath: string,
  content: string,
  stripped: string,
  issues: string[],
): void {
  const fnRe = /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z0-9_]+)\s*\([^)]*http\.ResponseWriter[^)]*\)/g;
  const fns = [...stripped.matchAll(fnRe)];
  if (fns.length <= 1) {
    if (!/\/\/\s*@public-route\s*:\s*\S+/.test(content) && !GO_AUTH_CALL_RE.test(stripped)) {
      issues.push(
        `${relPath}: Go HTTP handler missing authorization check (auth.RequirePermission/auth.FromContext) or '// @public-route: <reason>' (requires --approved-escalation public-route:<TICKET-ID> in verify-diff)`,
      );
    }
    return;
  }
  for (let i = 0; i < fns.length; i += 1) {
    const curr = fns[i];
    if (!curr || curr.index === undefined) continue;
    const end = fns[i + 1]?.index ?? stripped.length;
    const sBody = stripped.slice(curr.index, end);
    const rBody = content.slice(Math.max(0, curr.index - 120), end);
    if (GO_AUTH_CALL_RE.test(sBody) || /\/\/\s*@public-route\s*:\s*\S+/.test(rBody)) continue;
    issues.push(
      `${relPath}:${lineAtOffset(content, curr.index)}: Go HTTP handler '${curr[1] ?? "handler"}' missing authorization check (auth.RequirePermission/auth.FromContext) or local '// @public-route: <reason>'`,
    );
  }
}

function checkGoTransportAuthzAndWebhooks(
  relPath: string,
  content: string,
  issues: string[],
): void {
  if (!/^internal\/transport\/(?:http|rpc|grpc|connect)\//.test(relPath)) return;
  const lower = relPath.toLowerCase();
  const stripped = stripGoComments(content);
  if (lower.includes("webhook")) {
    const hasHmac =
      /\b(?:hmac\.Equal|subtle\.ConstantTimeCompare|VerifySignature|VerifyWebhook)\s*\(/.test(
        stripped,
      );
    if (!hasHmac) {
      issues.push(
        `${relPath}: Go webhook handler missing constant-time HMAC signature verification`,
      );
    }
    return;
  }
  if (!lower.includes("healthz") && stripped.includes("http.ResponseWriter")) {
    checkGoHttpHandlers(relPath, content, stripped, issues);
  }
}

function checkGoCrossSchemaSql(
  relPath: string,
  content: string,
  ownerModule: string,
  issues: string[],
): void {
  const re =
    /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|FROM|JOIN)\s+["']?schema_([a-z0-9_]+)\.([a-z0-9_]+)/gi;
  for (const match of content.matchAll(re)) {
    const targetSchema = match[1]?.toLowerCase();
    const targetTable = match[2]?.toLowerCase();
    if (!targetSchema || !targetTable || targetSchema === ownerModule.toLowerCase()) continue;
    if (targetSchema === "core" && targetTable === "audit_logs") continue;
    issues.push(
      `${relPath}: forbidden cross-module SQL access to 'schema_${targetSchema}.${targetTable}' from Go module '${ownerModule}'`,
    );
  }
}

function pushGoSelectStar(relPath: string, content: string, issues: string[]): void {
  const selectMatch = content.match(/\bSELECT\s+\*\s+FROM\b/i);
  if (!selectMatch) return;
  const lineTag =
    selectMatch.index !== undefined ? `:${lineAtOffset(content, selectMatch.index)}` : "";
  issues.push(
    `${relPath}${lineTag}: wildcard 'SELECT *' detected in Go/sqlc query (enumerate explicit columns)`,
  );
}

async function auditSingleGoFile(params: {
  targetRoot: string;
  relPath: string;
  hasAstGrep: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
}): Promise<void> {
  const { targetRoot, relPath, hasAstGrep, graph, issues } = params;
  const content = await Bun.file(join(targetRoot, relPath)).text();
  const ownerModule = relPath.match(/^internal\/modules\/([^/]+)\//)?.[1] ?? null;
  const graphKey = ownerModule ? `go:${ownerModule}` : null;
  if (graphKey && !graph.has(graphKey)) graph.set(graphKey, new Set());
  const ctx: GoFileContext = { relPath, ownerModule, graphKey, hasAstGrep, graph, issues };
  for (const spec of extractGoImports(content)) checkGoImportSpec(ctx, spec);

  if (ownerModule && relPath.startsWith(`internal/modules/${ownerModule}/infrastructure/`)) {
    checkGoCrossSchemaSql(relPath, content, ownerModule, issues);
    pushGoSelectStar(relPath, content, issues);
  }

  if (
    !hasAstGrep &&
    ownerModule &&
    relPath.startsWith(`internal/modules/${ownerModule}/domain/`) &&
    /\bos\.(?:Getenv|LookupEnv)\s*\(/.test(content)
  ) {
    issues.push(`${relPath}: Go domain layer must not call os.Getenv directly`);
  }
  if (
    !hasAstGrep &&
    /fmt\.Sprintf\s*\(\s*["`][^"`]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^"`]*%[sv]/i.test(content)
  ) {
    issues.push(
      `${relPath}: potential Go SQL injection via fmt.Sprintf (use parameterized sqlc/pgx placeholders)`,
    );
  }
  if (
    ownerModule &&
    relPath.startsWith(`internal/modules/${ownerModule}/infrastructure/`) &&
    /\bSELECT\b[\s\S]{0,200}\bFROM\b/i.test(content) &&
    !/\b(?:LIMIT|COUNT\s*\(|WHERE\s+[\w.]*id\s*=)\b/i.test(content)
  ) {
    issues.push(`${relPath}: unbounded Go SQL SELECT without LIMIT or primary-key WHERE predicate`);
  }
  checkGoTransportAuthzAndWebhooks(relPath, content, issues);
  checkGoHygiene(ctx, content);
}

async function collectGoModuleGraphEdges(
  targetRoot: string,
  relPath: string,
  graph: Map<string, Set<string>>,
): Promise<void> {
  const ownerModule = relPath.match(/^internal\/modules\/([^/]+)\//)?.[1] ?? null;
  if (!ownerModule) return;
  const graphKey = `go:${ownerModule}`;
  if (!graph.has(graphKey)) graph.set(graphKey, new Set());
  const content = await Bun.file(join(targetRoot, relPath)).text();
  for (const spec of extractGoImports(content)) {
    const targetMod = spec.match(/internal\/modules\/([^/]+)(?:\/|$)/)?.[1];
    if (targetMod && targetMod !== ownerModule) graph.get(graphKey)?.add(`go:${targetMod}`);
  }
}

async function scanSqlcQueries(
  targetRoot: string,
  changedFiles: Set<string> | undefined,
  issues: string[],
): Promise<number> {
  let scanned = 0;
  for (const relPath of await listSortedGlob(
    "internal/modules/*/infrastructure/**/*.sql",
    targetRoot,
  )) {
    if (changedFiles && !changedFiles.has(relPath)) continue;
    const ownerModule = relPath.match(/^internal\/modules\/([^/]+)\//)?.[1] ?? null;
    if (!ownerModule) continue;
    scanned += 1;
    const content = await Bun.file(join(targetRoot, relPath)).text();
    checkGoCrossSchemaSql(relPath, content, ownerModule, issues);
    pushGoSelectStar(relPath, content, issues);
  }
  return scanned;
}

export async function scanGoBoundaries(params: {
  targetRoot: string;
  changedFiles?: Set<string>;
  hasAstGrep?: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
}): Promise<number> {
  let scanned = 0;
  const patterns = ["internal/**/*.go", "cmd/**/*.go"];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, params.targetRoot)) {
      if (relPath.endsWith("_test.go")) continue;
      if (params.changedFiles && !params.changedFiles.has(relPath)) {
        if (relPath.startsWith("internal/modules/")) {
          await collectGoModuleGraphEdges(params.targetRoot, relPath, params.graph);
        }
        continue;
      }
      scanned += 1;
      await auditSingleGoFile({ ...params, hasAstGrep: Boolean(params.hasAstGrep), relPath });
    }
  }
  scanned += await scanSqlcQueries(params.targetRoot, params.changedFiles, params.issues);
  return scanned;
}
